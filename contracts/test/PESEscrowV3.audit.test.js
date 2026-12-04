// Regression tests for the findings of the 2026-11-20 audit (proof of concept: seven cases that passed
// against the previous contract). Each test fails against PESEscrowV3 v3.1 and passes against v3.2.
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");

// Test-only parameters, not pilot values. Every amount is in tinybar on Hedera (see the contract header).
const THRESHOLD = 70;
const AMOUNT = 1_000_000n; // tinybar
const WINDOW = 24 * 60 * 60;
const DELAY = 2 * 24 * 60 * 60;
const MAX_WINDOW = 30 * 24 * 60 * 60;
const MAX_PERIODS = 1000;
const Mode = { AUTO: 0, HYBRID: 1 };
const State = { None: 0n, PendingApproval: 1n, Approved: 2n, Released: 3n, Rejected: 4n, InReview: 5n, ClosedNoPay: 6n, BelowThreshold: 7n, Reopened: 8n };
const h = (label) => ethers.keccak256(ethers.toUtf8Bytes(label));

// Creation code that deploys the given runtime code.
function deployCode(runtimeHex) {
  const size = runtimeHex.length / 2;
  const sizeHex = size.toString(16).padStart(2, "0");
  // PUSH1 size, PUSH1 0x0c, PUSH1 0, CODECOPY, PUSH1 size, PUSH1 0, RETURN, then the runtime
  return "0x60" + sizeHex + "600c60003960" + sizeHex + "6000f3" + runtimeHex;
}
// Answers every call by growing memory while more than 50 000 gas is left, then returning all of it (the audit's return bomb).
const RETURN_BOMB = "5b596104000160009052620" + "0c3505a11600057596000f3";
// Never returns: loops until the gas given to it is gone.
const GAS_BURNER = "5b600056";
// Accepts the funds and returns exactly 90000 bytes, which a plain Solidity call would copy into memory.
const BIG_ANSWER = "620157" + "30" + "6000f3"; // PUSH3 0x015730 (=87856) PUSH1 0 RETURN
// STOP: accepts the funds and returns nothing.
const SILENT = "00";

async function deployRaw(signer, runtimeHex) {
  const tx = await signer.sendTransaction({ data: deployCode(runtimeHex) });
  return (await tx.wait()).contractAddress;
}

async function fixture() {
  const [admin, manager, oracle, producer, funder, stranger, other] = await ethers.getSigners();
  const om = await (await ethers.getContractFactory("OracleManager")).deploy();
  await om.authorizeOracle(oracle.address);
  const escrow = await (await ethers.getContractFactory("PESEscrowV3")).deploy(await om.getAddress(), admin.address, manager.address, WINDOW, DELAY);
  return { escrow, om, admin, manager, oracle, producer, funder, stranger, other };
}

async function agreement(c, mode, producer = c.producer.address, periodCount = 10, funding = AMOUNT * 5n) {
  const id = await c.escrow.agreementCount();
  await c.escrow.createAgreement(producer, c.funder.address, AMOUNT, THRESHOLD, mode, periodCount);
  if (funding > 0n) await c.escrow.connect(c.funder).deposit(id, { value: funding });
  return id;
}
const submit = (c, id, period, label, score = 90) => c.escrow.connect(c.oracle).submitBatch(id, period, h(label), score, 1);

describe("PESEscrowV3 audit findings (2026-11-20)", function () {
  describe("payout to a hostile recipient", function () {
    it("a producer that answers with a return bomb does not block the release, whatever the gas given", async function () {
      const c = await loadFixture(fixture);
      const bomb = await deployRaw(c.admin, RETURN_BOMB);
      expect((await ethers.provider.getCode(bomb)).length).to.equal(2 + 46); // the 23-byte runtime of the proof of concept
      const id = await agreement(c, Mode.AUTO, bomb);
      await submit(c, id, 1, "a");
      // up to 2^24, the most gas one transaction may carry (EIP-7825 cap enforced by the Hardhat network)
      for (const gasLimit of [1_000_000n, 5_000_000n, 15_000_000n, 16_777_216n]) {
        // simulated, so the period is not consumed by the first attempt
        await c.escrow.release.staticCall(id, 1, { gasLimit });
      }
      await c.escrow.release(id, 1);
      expect((await c.escrow.getPeriod(id, 1)).state).to.equal(State.Released);
      // the money is either in the recipient's hands or kept for it, never stuck as committed
      const pending = await c.escrow.pendingWithdrawals(bomb);
      expect((await ethers.provider.getBalance(bomb)) + pending).to.equal(AMOUNT);
      expect((await c.escrow.getAgreement(id)).committed).to.equal(0n);
      expect(await c.escrow.totalLiabilities()).to.equal(AMOUNT * 4n + pending);
    });

    it("a producer that burns every unit of gas it is given cannot block the release either", async function () {
      const c = await loadFixture(fixture);
      const burner = await deployRaw(c.admin, GAS_BURNER);
      const id = await agreement(c, Mode.AUTO, burner);
      await submit(c, id, 1, "a");
      const tx = await c.escrow.release(id, 1, { gasLimit: 400_000n });
      const receipt = await tx.wait();
      expect(receipt.gasUsed).to.be.lessThan(250_000n);
      expect(await c.escrow.pendingWithdrawals(burner)).to.equal(AMOUNT);
    });

    it("what the recipient answers is never copied: the release costs the same whatever the size of the answer", async function () {
      const c = await loadFixture(fixture);
      const silent = await deployRaw(c.admin, SILENT);
      const big = await deployRaw(c.admin, BIG_ANSWER);
      const idSilent = await agreement(c, Mode.AUTO, silent);
      const idBig = await agreement(c, Mode.AUTO, big);
      await submit(c, idSilent, 1, "s");
      await submit(c, idBig, 1, "b");
      const gasSilent = (await (await c.escrow.release(idSilent, 1)).wait()).gasUsed;
      const gasBig = (await (await c.escrow.release(idBig, 1)).wait()).gasUsed;
      // Both are paid at once. Producing 87 kB costs the recipient about 23 000 gas, and a call that copies
      // the answer into memory would add about as much again (46 000 or more in total).
      expect(await c.escrow.pendingWithdrawals(big)).to.equal(0n);
      expect(gasBig - gasSilent).to.be.lessThan(30_000n);
    });
  });

  describe("approval window", function () {
    it("refuses a window above 30 days, so the deadline can never wrap", async function () {
      const c = await loadFixture(fixture);
      await expect(c.escrow.setApprovalWindow(2n ** 64n)).to.be.revertedWithCustomError(c.escrow, "InvalidParams");
      await expect(c.escrow.setApprovalWindow(MAX_WINDOW + 1)).to.be.revertedWithCustomError(c.escrow, "InvalidParams");
      await expect(c.escrow.setApprovalWindow(MAX_WINDOW)).to.emit(c.escrow, "ApprovalWindowChanged").withArgs(WINDOW, MAX_WINDOW);
      expect(await c.escrow.MAX_APPROVAL_WINDOW()).to.equal(MAX_WINDOW);
    });

    it("refuses a window above the limit at deploy", async function () {
      const c = await loadFixture(fixture);
      const Escrow = await ethers.getContractFactory("PESEscrowV3");
      await expect(Escrow.deploy(await c.om.getAddress(), c.admin.address, c.manager.address, MAX_WINDOW + 1, DELAY)).to.be.revertedWithCustomError(Escrow, "InvalidParams");
      await expect(Escrow.deploy(await c.om.getAddress(), c.admin.address, c.manager.address, WINDOW, 0)).to.be.revertedWithCustomError(Escrow, "InvalidParams");
      await expect(Escrow.deploy(await c.om.getAddress(), c.admin.address, c.manager.address, WINDOW, 30 * 24 * 60 * 60 + 1)).to.be.revertedWithCustomError(Escrow, "InvalidParams");
    });

    it("a period submitted with the longest window can still be approved before its deadline", async function () {
      const c = await loadFixture(fixture);
      await c.escrow.setApprovalWindow(MAX_WINDOW);
      const id = await agreement(c, Mode.HYBRID);
      await submit(c, id, 1, "a");
      await c.escrow.connect(c.manager).approve(id, 1, h("a"));
      expect((await c.escrow.getPeriod(id, 1)).state).to.equal(State.Approved);
    });
  });

  describe("number of periods of an agreement", function () {
    it("takes a period count between 1 and the maximum when the agreement is created", async function () {
      const c = await loadFixture(fixture);
      const create = (n) => c.escrow.createAgreement(c.producer.address, c.funder.address, AMOUNT, THRESHOLD, Mode.AUTO, n);
      await expect(create(0)).to.be.revertedWithCustomError(c.escrow, "InvalidParams");
      await expect(create(MAX_PERIODS + 1)).to.be.revertedWithCustomError(c.escrow, "InvalidParams");
      await expect(create(MAX_PERIODS)).to.emit(c.escrow, "AgreementCreated").withArgs(0, c.producer.address, c.funder.address, AMOUNT, THRESHOLD, Mode.AUTO, MAX_PERIODS);
      expect((await c.escrow.getAgreement(0)).periodCount).to.equal(MAX_PERIODS);
    });

    it("one oracle key cannot burn or commit more periods than the agreement has, whatever the ids", async function () {
      const c = await loadFixture(fixture);
      const id = await agreement(c, Mode.AUTO, c.producer.address, 3, AMOUNT * 10n);
      for (const period of [10n ** 30n, 7n, 123456n]) await submit(c, id, period, `p${period}`, 100);
      await expect(submit(c, id, 4, "fourth", 100)).to.be.revertedWithCustomError(c.escrow, "PeriodLimitReached");
      expect((await c.escrow.getAgreement(id)).periodsOpened).to.equal(3);
      expect((await c.escrow.getAgreement(id)).committed).to.equal(AMOUNT * 3n);
    });

    it("a new score for a period already opened does not use another slot", async function () {
      const c = await loadFixture(fixture);
      const id = await agreement(c, Mode.HYBRID, c.producer.address, 1);
      await submit(c, id, 5, "first");
      await c.escrow.connect(c.manager).reject(id, 5, h("first"));
      await submit(c, id, 5, "second");
      expect((await c.escrow.getAgreement(id)).periodsOpened).to.equal(1);
    });

    it("the admin can raise the count, never lower it, never above the maximum", async function () {
      const c = await loadFixture(fixture);
      const id = await agreement(c, Mode.AUTO, c.producer.address, 2);
      await expect(c.escrow.connect(c.stranger).extendPeriods(id, 5)).to.be.revertedWithCustomError(c.escrow, "NotAdmin");
      await expect(c.escrow.extendPeriods(id, 2)).to.be.revertedWithCustomError(c.escrow, "InvalidParams");
      await expect(c.escrow.extendPeriods(id, 1)).to.be.revertedWithCustomError(c.escrow, "InvalidParams");
      await expect(c.escrow.extendPeriods(id, MAX_PERIODS + 1)).to.be.revertedWithCustomError(c.escrow, "InvalidParams");
      await expect(c.escrow.extendPeriods(99, 5)).to.be.revertedWithCustomError(c.escrow, "AgreementNotFound");
      await expect(c.escrow.extendPeriods(id, 5)).to.emit(c.escrow, "PeriodsExtended").withArgs(id, 2, 5);
      expect((await c.escrow.getAgreement(id)).periodCount).to.equal(5);
    });
  });

  describe("reopening a below-threshold period", function () {
    async function below(c, mode = Mode.HYBRID, period = 1) {
      const id = await agreement(c, mode);
      await submit(c, id, period, `low-${mode}-${period}`, 10);
      return id;
    }
    const reason = h("measurement station was offline; see audit note");

    it("lets the financial manager give the period a second score, in HYBRID and in AUTO", async function () {
      const c = await loadFixture(fixture);
      const hybrid = await below(c, Mode.HYBRID);
      await expect(c.escrow.connect(c.manager).reopen(hybrid, 1, h("low-1-1"), reason))
        .to.emit(c.escrow, "PeriodReopened").withArgs(hybrid, 1, c.manager.address, h("low-1-1"), reason, 1);
      expect((await c.escrow.getPeriod(hybrid, 1)).state).to.equal(State.Reopened);
      await submit(c, hybrid, 1, "again-h", 90);
      expect((await c.escrow.getPeriod(hybrid, 1)).state).to.equal(State.PendingApproval); // a HYBRID score still goes through the manager

      const auto = await below(c, Mode.AUTO);
      await c.escrow.connect(c.manager).reopen(auto, 1, h("low-0-1"), reason);
      await submit(c, auto, 1, "again-a", 90);
      expect((await c.escrow.getPeriod(auto, 1)).state).to.equal(State.Approved);
    });

    it("recovers a period burned by a score of zero on an id nobody had used", async function () {
      const c = await loadFixture(fixture);
      const id = await agreement(c, Mode.HYBRID);
      await submit(c, id, 999999, "grief", 0);
      await expect(submit(c, id, 999999, "legit", 95)).to.be.revertedWithCustomError(c.escrow, "InvalidState");
      await c.escrow.connect(c.manager).reopen(id, 999999, h("grief"), reason);
      await submit(c, id, 999999, "legit", 95);
      expect((await c.escrow.getPeriod(id, 999999)).state).to.equal(State.PendingApproval);
    });

    it("works only for the financial manager, on a below-threshold period, with the audit hash that was scored and a reason", async function () {
      const c = await loadFixture(fixture);
      const id = await below(c);
      await expect(c.escrow.connect(c.stranger).reopen(id, 1, h("low-1-1"), reason)).to.be.revertedWithCustomError(c.escrow, "NotFinancialManager");
      await expect(c.escrow.connect(c.admin).reopen(id, 1, h("low-1-1"), reason)).to.be.revertedWithCustomError(c.escrow, "NotFinancialManager");
      await expect(c.escrow.connect(c.manager).reopen(id, 1, h("other"), reason)).to.be.revertedWithCustomError(c.escrow, "AuditHashMismatch");
      await expect(c.escrow.connect(c.manager).reopen(id, 1, h("low-1-1"), ethers.ZeroHash)).to.be.revertedWithCustomError(c.escrow, "InvalidParams");
      await expect(c.escrow.connect(c.manager).reopen(id, 2, h("x"), reason)).to.be.revertedWithCustomError(c.escrow, "InvalidState"); // never scored
      await submit(c, id, 3, "good", 90); // pending, not below threshold
      await expect(c.escrow.connect(c.manager).reopen(id, 3, h("good"), reason)).to.be.revertedWithCustomError(c.escrow, "InvalidState");
      await expect(c.escrow.connect(c.manager).reopen(77, 1, h("x"), reason)).to.be.revertedWithCustomError(c.escrow, "AgreementNotFound");
    });

    it("never by the account that submitted the score", async function () {
      const c = await loadFixture(fixture);
      const escrow = await (await ethers.getContractFactory("PESEscrowV3")).deploy(await c.om.getAddress(), c.admin.address, c.oracle.address, WINDOW, DELAY);
      await escrow.createAgreement(c.producer.address, c.funder.address, AMOUNT, THRESHOLD, Mode.AUTO, 5);
      await escrow.connect(c.oracle).submitBatch(0, 1, h("low"), 10, 1);
      await expect(escrow.connect(c.oracle).reopen(0, 1, h("low"), h("why"))).to.be.revertedWithCustomError(escrow, "SameAccount");
    });

    it("is limited to two reopenings of the same period", async function () {
      const c = await loadFixture(fixture);
      const id = await agreement(c, Mode.AUTO);
      for (let i = 1; i <= 2; i++) {
        await submit(c, id, 1, `s${i}`, 10);
        await c.escrow.connect(c.manager).reopen(id, 1, h(`s${i}`), reason);
        expect(await c.escrow.reopenings(id, 1)).to.equal(i);
      }
      await submit(c, id, 1, "s3", 10);
      await expect(c.escrow.connect(c.manager).reopen(id, 1, h("s3"), reason)).to.be.revertedWithCustomError(c.escrow, "ReopenLimitReached");
      expect((await c.escrow.getPeriod(id, 1)).state).to.equal(State.BelowThreshold);
      expect(await c.escrow.MAX_REOPENINGS()).to.equal(2);
    });

    it("is blocked while paused and on a deactivated agreement, and an audit hash is still never reused", async function () {
      const c = await loadFixture(fixture);
      const id = await below(c);
      await c.escrow.pause();
      await expect(c.escrow.connect(c.manager).reopen(id, 1, h("low-1-1"), reason)).to.be.revertedWithCustomError(c.escrow, "ContractPaused");
      await c.escrow.unpause();
      await c.escrow.connect(c.manager).reopen(id, 1, h("low-1-1"), reason);
      await expect(submit(c, id, 1, "low-1-1", 90)).to.be.revertedWithCustomError(c.escrow, "AuditHashUsed");
      const other = await below(c, Mode.HYBRID, 2);
      await c.escrow.deactivateAgreement(other);
      await expect(c.escrow.connect(c.manager).reopen(other, 2, h("low-1-2"), reason)).to.be.revertedWithCustomError(c.escrow, "AgreementInactive");
    });
  });

  describe("change of the financial manager", function () {
    it("is immediate only while the contract has no agreement (wiring right after deploy)", async function () {
      const c = await loadFixture(fixture);
      await expect(c.escrow.setFinancialManager(c.other.address)).to.emit(c.escrow, "FinancialManagerChanged").withArgs(c.manager.address, c.other.address);
      await agreement(c, Mode.AUTO);
      await expect(c.escrow.setFinancialManager(c.stranger.address)).to.be.revertedWithCustomError(c.escrow, "TimelockRequired");
    });

    it("afterwards waits for the delay: propose, then apply, and the admin cannot swap and approve at once", async function () {
      const c = await loadFixture(fixture);
      const id = await agreement(c, Mode.HYBRID);
      await submit(c, id, 1, "c");
      const tx = await c.escrow.proposeFinancialManager(c.admin.address);
      const at = BigInt((await ethers.provider.getBlock(tx.blockNumber)).timestamp) + BigInt(DELAY);
      await expect(tx).to.emit(c.escrow, "FinancialManagerProposed").withArgs(c.manager.address, c.admin.address, at);
      expect(await c.escrow.pendingFinancialManager()).to.equal(c.admin.address);
      await expect(c.escrow.applyFinancialManager()).to.be.revertedWithCustomError(c.escrow, "DeadlineNotReached");
      await expect(c.escrow.approve(id, 1, h("c"))).to.be.revertedWithCustomError(c.escrow, "NotFinancialManager");
      await time.increase(DELAY);
      await expect(c.escrow.applyFinancialManager()).to.emit(c.escrow, "FinancialManagerChanged").withArgs(c.manager.address, c.admin.address);
      expect(await c.escrow.financialManager()).to.equal(c.admin.address);
      expect(await c.escrow.pendingFinancialManager()).to.equal(ethers.ZeroAddress);
      await expect(c.escrow.applyFinancialManager()).to.be.revertedWithCustomError(c.escrow, "NothingPending");
    });

    it("can be cancelled during the wait, and only the admin proposes, applies or cancels", async function () {
      const c = await loadFixture(fixture);
      await agreement(c, Mode.AUTO);
      await expect(c.escrow.connect(c.stranger).proposeFinancialManager(c.other.address)).to.be.revertedWithCustomError(c.escrow, "NotAdmin");
      await expect(c.escrow.proposeFinancialManager(ethers.ZeroAddress)).to.be.revertedWithCustomError(c.escrow, "ZeroAddress");
      await expect(c.escrow.proposeFinancialManager(c.manager.address)).to.be.revertedWithCustomError(c.escrow, "SameAccount");
      await expect(c.escrow.cancelFinancialManagerChange()).to.be.revertedWithCustomError(c.escrow, "NothingPending");
      await c.escrow.proposeFinancialManager(c.other.address);
      await expect(c.escrow.connect(c.stranger).applyFinancialManager()).to.be.revertedWithCustomError(c.escrow, "NotAdmin");
      await expect(c.escrow.connect(c.stranger).cancelFinancialManagerChange()).to.be.revertedWithCustomError(c.escrow, "NotAdmin");
      await expect(c.escrow.cancelFinancialManagerChange()).to.emit(c.escrow, "FinancialManagerChangeCancelled").withArgs(c.other.address);
      await time.increase(DELAY);
      await expect(c.escrow.applyFinancialManager()).to.be.revertedWithCustomError(c.escrow, "NothingPending");
      expect(await c.escrow.financialManager()).to.equal(c.manager.address);
    });

    it("the delay is fixed at deploy and public", async function () {
      const c = await loadFixture(fixture);
      expect(await c.escrow.managerChangeDelay()).to.equal(DELAY);
    });
  });

  describe("the audit hash", function () {
    it("a score with a zero audit hash is refused", async function () {
      const c = await loadFixture(fixture);
      const id = await agreement(c, Mode.AUTO);
      await expect(c.escrow.connect(c.oracle).submitBatch(id, 1, ethers.ZeroHash, 10, 1)).to.be.revertedWithCustomError(c.escrow, "InvalidParams");
    });

    it("approve and reject name the score the manager looked at: a score replaced meanwhile makes the call fail", async function () {
      const c = await loadFixture(fixture);
      const id = await agreement(c, Mode.HYBRID);
      await submit(c, id, 1, "first", 90);
      await c.escrow.connect(c.manager).reject(id, 1, h("first"));
      await submit(c, id, 1, "second", 95);
      await expect(c.escrow.connect(c.manager).approve(id, 1, h("first"))).to.be.revertedWithCustomError(c.escrow, "AuditHashMismatch");
      await expect(c.escrow.connect(c.manager).reject(id, 1, h("first"))).to.be.revertedWithCustomError(c.escrow, "AuditHashMismatch");
      await expect(c.escrow.connect(c.manager).approve(id, 1, h("second"))).to.emit(c.escrow, "PeriodApproved");
    });
  });

  describe("the oracle manager of the escrow", function () {
    it("the admin can point the escrow to another OracleManager, with an event", async function () {
      const c = await loadFixture(fixture);
      const id = await agreement(c, Mode.AUTO);
      const fresh = await (await ethers.getContractFactory("OracleManager")).deploy();
      await fresh.authorizeOracle(c.other.address);
      await expect(c.escrow.connect(c.stranger).setOracleManager(await fresh.getAddress())).to.be.revertedWithCustomError(c.escrow, "NotAdmin");
      await expect(c.escrow.setOracleManager(ethers.ZeroAddress)).to.be.revertedWithCustomError(c.escrow, "ZeroAddress");
      await expect(c.escrow.setOracleManager(c.stranger.address)).to.be.revertedWithCustomError(c.escrow, "NotAContract");
      await expect(c.escrow.setOracleManager(await fresh.getAddress())).to.emit(c.escrow, "OracleManagerChanged").withArgs(await c.om.getAddress(), await fresh.getAddress());
      await expect(submit(c, id, 1, "old oracle")).to.be.revertedWithCustomError(c.escrow, "NotOracle");
      await c.escrow.connect(c.other).submitBatch(id, 1, h("new oracle"), 90, 1);
      expect((await c.escrow.getPeriod(id, 1)).state).to.equal(State.Approved);
    });
  });
});
