const { expect } = require("chai");
const { ethers, network } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");

// Test-only parameters. They are NOT pilot values: the real score threshold, period amount and
// approval window are configuration decided with the environmental board.
const THRESHOLD = 70;
const PERIOD_AMOUNT = ethers.parseEther("1");
const APPROVAL_WINDOW = 24 * 60 * 60;

const State = { None: 0n, PendingApproval: 1n, Approved: 2n, Released: 3n, Rejected: 4n, InReview: 5n, ClosedNoPay: 6n, BelowThreshold: 7n, Reopened: 8n };
const Mode = { AUTO: 0, HYBRID: 1 };
const PERIODS = 50;
const MANAGER_DELAY = 24 * 60 * 60;
async function hashOf(escrow, agreementId, periodId) {
  return (await escrow.getPeriod(agreementId, periodId)).auditHash;
}


function hash(label) {
  return ethers.keccak256(ethers.toUtf8Bytes(label));
}

async function deployFixture() {
  const [admin, financialManager, oracle, producer, funder, stranger, newAdmin] = await ethers.getSigners();

  const OracleManager = await ethers.getContractFactory("OracleManager");
  const oracleManager = await OracleManager.deploy();
  await oracleManager.authorizeOracle(oracle.address);

  const Escrow = await ethers.getContractFactory("PESEscrowV3");
  const escrow = await Escrow.deploy(
    await oracleManager.getAddress(),
    admin.address,
    financialManager.address,
    APPROVAL_WINDOW,
    MANAGER_DELAY
  );
  await escrow.waitForDeployment();

  return { escrow, oracleManager, admin, financialManager, oracle, producer, funder, stranger, newAdmin };
}

// Agreement 0 in AUTO mode, funded with `funding` by `funder`.
async function autoAgreement(ctx, funding = ethers.parseEther("5")) {
  await ctx.escrow.createAgreement(ctx.producer.address, ctx.funder.address, PERIOD_AMOUNT, THRESHOLD, Mode.AUTO, PERIODS);
  await ctx.escrow.connect(ctx.funder).deposit(0, { value: funding });
  return 0;
}

async function hybridAgreement(ctx, funding = ethers.parseEther("5")) {
  await ctx.escrow.createAgreement(ctx.producer.address, ctx.funder.address, PERIOD_AMOUNT, THRESHOLD, Mode.HYBRID, PERIODS);
  await ctx.escrow.connect(ctx.funder).deposit(0, { value: funding });
  return 0;
}

async function submit(ctx, id, period, label, score = 90, version = 1) {
  return ctx.escrow.connect(ctx.oracle).submitBatch(id, period, hash(label), score, version);
}

describe("PESEscrowV3", function () {
  describe("Deployment", function () {
    it("sets the admin, financial manager and oracle manager from the constructor, not from msg.sender", async function () {
      const { escrow, oracleManager, admin, financialManager } = await loadFixture(deployFixture);
      expect(await escrow.admin()).to.equal(admin.address);
      expect(await escrow.financialManager()).to.equal(financialManager.address);
      expect(await escrow.oracleManager()).to.equal(await oracleManager.getAddress());
      expect(await escrow.approvalWindow()).to.equal(APPROVAL_WINDOW);
    });

    it("rejects zero addresses and a zero approval window", async function () {
      const { oracleManager, admin, financialManager } = await loadFixture(deployFixture);
      const Escrow = await ethers.getContractFactory("PESEscrowV3");
      const om = await oracleManager.getAddress();
      await expect(Escrow.deploy(ethers.ZeroAddress, admin.address, financialManager.address, 1, 1)).to.be.revertedWithCustomError(Escrow, "ZeroAddress");
      await expect(Escrow.deploy(om, ethers.ZeroAddress, financialManager.address, 1, 1)).to.be.revertedWithCustomError(Escrow, "ZeroAddress");
      await expect(Escrow.deploy(om, admin.address, ethers.ZeroAddress, 1, 1)).to.be.revertedWithCustomError(Escrow, "ZeroAddress");
      await expect(Escrow.deploy(om, admin.address, financialManager.address, 0, 1)).to.be.revertedWithCustomError(Escrow, "InvalidParams");
    });

    it("refuses HBAR sent directly, so no balance exists without an agreement", async function () {
      const { escrow, stranger } = await loadFixture(deployFixture);
      await expect(stranger.sendTransaction({ to: await escrow.getAddress(), value: 1n })).to.be.revertedWithCustomError(escrow, "DirectDepositNotAllowed");
    });
  });

  describe("Agreements", function () {
    it("lets only the admin create agreements, and the first on-chain ID is 0", async function () {
      const ctx = await loadFixture(deployFixture);
      await expect(ctx.escrow.connect(ctx.stranger).createAgreement(ctx.producer.address, ctx.funder.address, PERIOD_AMOUNT, THRESHOLD, Mode.AUTO, PERIODS)).to.be.revertedWithCustomError(ctx.escrow, "NotAdmin");
      await expect(ctx.escrow.createAgreement(ctx.producer.address, ctx.funder.address, PERIOD_AMOUNT, THRESHOLD, Mode.AUTO, PERIODS))
        .to.emit(ctx.escrow, "AgreementCreated").withArgs(0, ctx.producer.address, ctx.funder.address, PERIOD_AMOUNT, THRESHOLD, Mode.AUTO, PERIODS);
      await ctx.escrow.createAgreement(ctx.producer.address, ctx.funder.address, PERIOD_AMOUNT, THRESHOLD, Mode.HYBRID, PERIODS);
      expect((await ctx.escrow.getAgreement(0)).funder).to.equal(ctx.funder.address); // fixed before any deposit
      expect(await ctx.escrow.agreementCount()).to.equal(2);
    });

    it("rejects invalid parameters", async function () {
      const { escrow, producer, funder } = await loadFixture(deployFixture);
      await expect(escrow.createAgreement(ethers.ZeroAddress, funder.address, PERIOD_AMOUNT, THRESHOLD, Mode.AUTO, PERIODS)).to.be.revertedWithCustomError(escrow, "ZeroAddress");
      await expect(escrow.createAgreement(producer.address, ethers.ZeroAddress, PERIOD_AMOUNT, THRESHOLD, Mode.AUTO, PERIODS)).to.be.revertedWithCustomError(escrow, "ZeroAddress");
      await expect(escrow.createAgreement(producer.address, producer.address, PERIOD_AMOUNT, THRESHOLD, Mode.AUTO, PERIODS)).to.be.revertedWithCustomError(escrow, "SameAccount");
      await expect(escrow.createAgreement(producer.address, funder.address, 0, THRESHOLD, Mode.AUTO, PERIODS)).to.be.revertedWithCustomError(escrow, "InvalidParams");
      await expect(escrow.createAgreement(producer.address, funder.address, PERIOD_AMOUNT, 0, Mode.AUTO, PERIODS)).to.be.revertedWithCustomError(escrow, "InvalidParams");
      await expect(escrow.createAgreement(producer.address, funder.address, PERIOD_AMOUNT, 101, Mode.AUTO, PERIODS)).to.be.revertedWithCustomError(escrow, "InvalidParams");
    });

    it("reverts on unknown agreement IDs", async function () {
      const { escrow, funder } = await loadFixture(deployFixture);
      await expect(escrow.connect(funder).deposit(0, { value: 1 })).to.be.revertedWithCustomError(escrow, "AgreementNotFound");
      await expect(escrow.getAgreement(7)).to.be.revertedWithCustomError(escrow, "AgreementNotFound");
    });
  });

  describe("Deposits (funder fixed by the admin)", function () {
    it("credits deposits from the funder set at creation", async function () {
      const ctx = await loadFixture(deployFixture);
      await ctx.escrow.createAgreement(ctx.producer.address, ctx.funder.address, PERIOD_AMOUNT, THRESHOLD, Mode.AUTO, PERIODS);
      await expect(ctx.escrow.connect(ctx.funder).deposit(0, { value: 3n })).to.emit(ctx.escrow, "Deposited").withArgs(0, ctx.funder.address, 3n);
      await ctx.escrow.connect(ctx.funder).deposit(0, { value: 4n });
      const a = await ctx.escrow.getAgreement(0);
      expect(a.funder).to.equal(ctx.funder.address);
      expect(a.deposited).to.equal(7n);
      expect(await ctx.escrow.totalLiabilities()).to.equal(7n);
      expect(await ethers.provider.getBalance(await ctx.escrow.getAddress())).to.equal(7n);
    });

    it("rejects a second depositor and zero-value deposits", async function () {
      const ctx = await loadFixture(deployFixture);
      await autoAgreement(ctx);
      await expect(ctx.escrow.connect(ctx.stranger).deposit(0, { value: 1 })).to.be.revertedWithCustomError(ctx.escrow, "NotFunder");
      await expect(ctx.escrow.connect(ctx.funder).deposit(0, { value: 0 })).to.be.revertedWithCustomError(ctx.escrow, "ZeroValue");
    });

    it("cannot be taken over by depositing first (front-running regression)", async function () {
      const ctx = await loadFixture(deployFixture);
      await ctx.escrow.createAgreement(ctx.producer.address, ctx.funder.address, PERIOD_AMOUNT, THRESHOLD, Mode.AUTO, PERIODS);
      // An attacker racing the real funder with 1 unit must fail, and the real funder must still be able to fund.
      await expect(ctx.escrow.connect(ctx.stranger).deposit(0, { value: 1 })).to.be.revertedWithCustomError(ctx.escrow, "NotFunder");
      await expect(ctx.escrow.connect(ctx.producer).deposit(0, { value: 1 })).to.be.revertedWithCustomError(ctx.escrow, "NotFunder");
      await ctx.escrow.connect(ctx.funder).deposit(0, { value: 5n });
      const a = await ctx.escrow.getAgreement(0);
      expect(a.funder).to.equal(ctx.funder.address);
      expect(a.deposited).to.equal(5n);
    });

    it("lets only the admin correct the funder, and only before the first deposit", async function () {
      const ctx = await loadFixture(deployFixture);
      await ctx.escrow.createAgreement(ctx.producer.address, ctx.funder.address, PERIOD_AMOUNT, THRESHOLD, Mode.AUTO, PERIODS);
      await expect(ctx.escrow.connect(ctx.funder).setFunder(0, ctx.stranger.address)).to.be.revertedWithCustomError(ctx.escrow, "NotAdmin");
      await expect(ctx.escrow.setFunder(0, ethers.ZeroAddress)).to.be.revertedWithCustomError(ctx.escrow, "ZeroAddress");
      await expect(ctx.escrow.setFunder(0, ctx.producer.address)).to.be.revertedWithCustomError(ctx.escrow, "SameAccount");
      await expect(ctx.escrow.setFunder(7, ctx.stranger.address)).to.be.revertedWithCustomError(ctx.escrow, "AgreementNotFound");
      await expect(ctx.escrow.setFunder(0, ctx.stranger.address))
        .to.emit(ctx.escrow, "FunderChanged").withArgs(0, ctx.funder.address, ctx.stranger.address);
      await expect(ctx.escrow.connect(ctx.funder).deposit(0, { value: 1 })).to.be.revertedWithCustomError(ctx.escrow, "NotFunder");
      await ctx.escrow.connect(ctx.stranger).deposit(0, { value: 1 });
      await expect(ctx.escrow.setFunder(0, ctx.funder.address)).to.be.revertedWithCustomError(ctx.escrow, "InvalidState");
    });

    it("rejects deposits into a deactivated agreement", async function () {
      const ctx = await loadFixture(deployFixture);
      await autoAgreement(ctx);
      await ctx.escrow.deactivateAgreement(0);
      await expect(ctx.escrow.connect(ctx.funder).deposit(0, { value: 1 })).to.be.revertedWithCustomError(ctx.escrow, "AgreementInactive");
    });
  });

  describe("submitBatch in AUTO mode", function () {
    it("accepts batches only from authorized oracles", async function () {
      const ctx = await loadFixture(deployFixture);
      await autoAgreement(ctx);
      await expect(ctx.escrow.connect(ctx.stranger).submitBatch(0, 1, hash("a"), 90, 1)).to.be.revertedWithCustomError(ctx.escrow, "NotOracle");
    });

    it("approves and reserves the period amount when the score reaches the threshold (agreement ID 0)", async function () {
      const ctx = await loadFixture(deployFixture);
      await autoAgreement(ctx);
      await expect(submit(ctx, 0, 1, "a", THRESHOLD, 3))
        .to.emit(ctx.escrow, "BatchSubmitted").withArgs(0, 1, hash("a"), THRESHOLD, 3, State.Approved);
      const p = await ctx.escrow.getPeriod(0, 1);
      expect(p.state).to.equal(State.Approved);
      expect(p.scoreVersion).to.equal(3);
      expect((await ctx.escrow.getAgreement(0)).committed).to.equal(PERIOD_AMOUNT);
      expect(await ctx.escrow.freeBalance(0)).to.equal(ethers.parseEther("4"));
    });

    it("marks the period BelowThreshold when the score is below the threshold, without reserving funds", async function () {
      const ctx = await loadFixture(deployFixture);
      await autoAgreement(ctx);
      await expect(submit(ctx, 0, 1, "a", THRESHOLD - 1))
        .to.emit(ctx.escrow, "BatchSubmitted").withArgs(0, 1, hash("a"), THRESHOLD - 1, 1, State.BelowThreshold);
      expect((await ctx.escrow.getPeriod(0, 1)).state).to.equal(State.BelowThreshold);
      expect((await ctx.escrow.getAgreement(0)).committed).to.equal(0);
    });

    it("rejects scores above 100", async function () {
      const ctx = await loadFixture(deployFixture);
      await autoAgreement(ctx);
      await expect(submit(ctx, 0, 1, "a", 101)).to.be.revertedWithCustomError(ctx.escrow, "ScoreOutOfRange");
    });

    it("rejects replays of an audit hash, even for another period or agreement", async function () {
      const ctx = await loadFixture(deployFixture);
      await autoAgreement(ctx);
      await ctx.escrow.createAgreement(ctx.producer.address, ctx.funder.address, PERIOD_AMOUNT, THRESHOLD, Mode.AUTO, PERIODS);
      await submit(ctx, 0, 1, "same");
      await expect(submit(ctx, 0, 1, "same")).to.be.revertedWithCustomError(ctx.escrow, "AuditHashUsed");
      await expect(submit(ctx, 0, 2, "same")).to.be.revertedWithCustomError(ctx.escrow, "AuditHashUsed");
      await expect(submit(ctx, 1, 1, "same")).to.be.revertedWithCustomError(ctx.escrow, "AuditHashUsed");
    });

    it("does not allow a second batch for a period that is already approved or released", async function () {
      const ctx = await loadFixture(deployFixture);
      await autoAgreement(ctx);
      await submit(ctx, 0, 1, "a");
      await expect(submit(ctx, 0, 1, "b")).to.be.revertedWithCustomError(ctx.escrow, "InvalidState");
      await ctx.escrow.release(0, 1);
      await expect(submit(ctx, 0, 1, "c")).to.be.revertedWithCustomError(ctx.escrow, "InvalidState");
    });

    it("reverts when the free balance cannot cover the approved amount", async function () {
      const ctx = await loadFixture(deployFixture);
      await autoAgreement(ctx, PERIOD_AMOUNT); // funds exactly one period
      await submit(ctx, 0, 1, "a");
      await expect(submit(ctx, 0, 2, "b")).to.be.revertedWithCustomError(ctx.escrow, "InsufficientFreeBalance");
    });

    it("never re-scores a period that failed the threshold (AUTO re-submission regression)", async function () {
      const ctx = await loadFixture(deployFixture);
      await autoAgreement(ctx);
      await submit(ctx, 0, 1, "low", 10);
      // A second score for the same period, even a passing one, must not turn it into a payment.
      await expect(submit(ctx, 0, 1, "better", 95)).to.be.revertedWithCustomError(ctx.escrow, "InvalidState");
      expect((await ctx.escrow.getPeriod(0, 1)).state).to.equal(State.BelowThreshold);
      expect((await ctx.escrow.getAgreement(0)).committed).to.equal(0);
      await expect(ctx.escrow.closeNoPay(0, 1)).to.be.revertedWithCustomError(ctx.escrow, "InvalidState"); // already final
    });
  });

  describe("HYBRID mode (two-step approval)", function () {
    it("holds an eligible period as PendingApproval without reserving funds", async function () {
      const ctx = await loadFixture(deployFixture);
      await hybridAgreement(ctx);
      await submit(ctx, 0, 1, "a");
      const p = await ctx.escrow.getPeriod(0, 1);
      expect(p.state).to.equal(State.PendingApproval);
      expect(p.approvalDeadline).to.be.greaterThan(0);
      expect((await ctx.escrow.getAgreement(0)).committed).to.equal(0);
      await expect(ctx.escrow.release(0, 1)).to.be.revertedWithCustomError(ctx.escrow, "InvalidState");
    });

    it("lets only the financial manager approve, and reserves the amount on approval", async function () {
      const ctx = await loadFixture(deployFixture);
      await hybridAgreement(ctx);
      await submit(ctx, 0, 1, "a");
      await expect(ctx.escrow.connect(ctx.stranger).approve(0, 1, await hashOf(ctx.escrow, 0, 1))).to.be.revertedWithCustomError(ctx.escrow, "NotFinancialManager");
      await expect(ctx.escrow.connect(ctx.oracle).approve(0, 1, await hashOf(ctx.escrow, 0, 1))).to.be.revertedWithCustomError(ctx.escrow, "NotFinancialManager");
      await expect(ctx.escrow.connect(ctx.financialManager).approve(0, 1, await hashOf(ctx.escrow, 0, 1))).to.emit(ctx.escrow, "PeriodApproved").withArgs(0, 1, ctx.financialManager.address);
      expect((await ctx.escrow.getAgreement(0)).committed).to.equal(PERIOD_AMOUNT);
    });

    it("never lets the account that submitted the batch also approve it", async function () {
      const ctx = await loadFixture(deployFixture);
      await hybridAgreement(ctx);
      await ctx.oracleManager.authorizeOracle(ctx.financialManager.address);
      await ctx.escrow.connect(ctx.financialManager).submitBatch(0, 1, hash("a"), 90, 1);
      await expect(ctx.escrow.connect(ctx.financialManager).approve(0, 1, await hashOf(ctx.escrow, 0, 1))).to.be.revertedWithCustomError(ctx.escrow, "SameAccount");
    });

    it("refuses approval after the deadline, and anyone can then expire it into review", async function () {
      const ctx = await loadFixture(deployFixture);
      await hybridAgreement(ctx);
      await submit(ctx, 0, 1, "a");
      await expect(ctx.escrow.expire(0, 1)).to.be.revertedWithCustomError(ctx.escrow, "DeadlineNotReached");
      await time.increase(APPROVAL_WINDOW + 1);
      await expect(ctx.escrow.connect(ctx.financialManager).approve(0, 1, await hashOf(ctx.escrow, 0, 1))).to.be.revertedWithCustomError(ctx.escrow, "DeadlinePassed");
      await expect(ctx.escrow.connect(ctx.stranger).expire(0, 1)).to.emit(ctx.escrow, "PeriodExpired").withArgs(0, 1);
      expect((await ctx.escrow.getPeriod(0, 1)).state).to.equal(State.InReview);
    });

    it("lets the financial manager reject, and the period can be resubmitted with a new audit hash", async function () {
      const ctx = await loadFixture(deployFixture);
      await hybridAgreement(ctx);
      await submit(ctx, 0, 1, "a");
      await expect(ctx.escrow.connect(ctx.stranger).reject(0, 1, await hashOf(ctx.escrow, 0, 1))).to.be.revertedWithCustomError(ctx.escrow, "NotFinancialManager");
      await ctx.escrow.connect(ctx.financialManager).reject(0, 1, await hashOf(ctx.escrow, 0, 1));
      expect((await ctx.escrow.getPeriod(0, 1)).state).to.equal(State.Rejected);
      await submit(ctx, 0, 1, "a-again");
      expect((await ctx.escrow.getPeriod(0, 1)).state).to.equal(State.PendingApproval);
    });

    it("re-scores an expired (in review) period back into the manager's queue", async function () {
      const ctx = await loadFixture(deployFixture);
      await hybridAgreement(ctx);
      await submit(ctx, 0, 1, "a");
      await time.increase(APPROVAL_WINDOW + 1);
      await ctx.escrow.expire(0, 1);
      await submit(ctx, 0, 1, "a-review");
      expect((await ctx.escrow.getPeriod(0, 1)).state).to.equal(State.PendingApproval);
    });

    it("keeps a below-threshold score final in HYBRID too", async function () {
      const ctx = await loadFixture(deployFixture);
      await hybridAgreement(ctx);
      await submit(ctx, 0, 1, "low", THRESHOLD - 1);
      expect((await ctx.escrow.getPeriod(0, 1)).state).to.equal(State.BelowThreshold);
      await expect(submit(ctx, 0, 1, "high", 99)).to.be.revertedWithCustomError(ctx.escrow, "InvalidState");
    });

    it("refuses to approve (commit funds) on a deactivated agreement", async function () {
      const ctx = await loadFixture(deployFixture);
      await hybridAgreement(ctx);
      await submit(ctx, 0, 1, "a");
      await ctx.escrow.deactivateAgreement(0);
      await expect(ctx.escrow.connect(ctx.financialManager).approve(0, 1, await hashOf(ctx.escrow, 0, 1))).to.be.revertedWithCustomError(ctx.escrow, "AgreementInactive");
      expect((await ctx.escrow.getAgreement(0)).committed).to.equal(0);
    });
  });

  describe("release", function () {
    it("pays the producer exactly the period amount from the escrow and updates the accounting", async function () {
      const ctx = await loadFixture(deployFixture);
      await autoAgreement(ctx);
      await submit(ctx, 0, 1, "a");
      const before = await ethers.provider.getBalance(ctx.producer.address);
      await expect(ctx.escrow.connect(ctx.stranger).release(0, 1))
        .to.emit(ctx.escrow, "PeriodReleased").withArgs(0, 1, ctx.producer.address, PERIOD_AMOUNT);
      expect((await ethers.provider.getBalance(ctx.producer.address)) - before).to.equal(PERIOD_AMOUNT);
      const a = await ctx.escrow.getAgreement(0);
      expect(a.released).to.equal(PERIOD_AMOUNT);
      expect(a.committed).to.equal(0);
      expect(await ctx.escrow.totalLiabilities()).to.equal(ethers.parseEther("4"));
      expect(await ethers.provider.getBalance(await ctx.escrow.getAddress())).to.equal(ethers.parseEther("4"));
      expect((await ctx.escrow.getPeriod(0, 1)).state).to.equal(State.Released);
    });

    it("cannot release twice or release a period that is not approved", async function () {
      const ctx = await loadFixture(deployFixture);
      await autoAgreement(ctx);
      await expect(ctx.escrow.release(0, 1)).to.be.revertedWithCustomError(ctx.escrow, "InvalidState");
      await submit(ctx, 0, 1, "a");
      await ctx.escrow.release(0, 1);
      await expect(ctx.escrow.release(0, 1)).to.be.revertedWithCustomError(ctx.escrow, "InvalidState");
    });

    it("never pays more than what the agreement deposited, across many periods", async function () {
      const ctx = await loadFixture(deployFixture);
      await autoAgreement(ctx, PERIOD_AMOUNT * 2n);
      await submit(ctx, 0, 1, "a");
      await submit(ctx, 0, 2, "b");
      await expect(submit(ctx, 0, 3, "c")).to.be.revertedWithCustomError(ctx.escrow, "InsufficientFreeBalance");
      await ctx.escrow.release(0, 1);
      await ctx.escrow.release(0, 2);
      const a = await ctx.escrow.getAgreement(0);
      expect(a.released).to.equal(a.deposited);
    });

    it("keeps one agreement's funds out of reach of another agreement", async function () {
      const ctx = await loadFixture(deployFixture);
      await autoAgreement(ctx, PERIOD_AMOUNT); // agreement 0 holds one period
      await ctx.escrow.createAgreement(ctx.stranger.address, ctx.funder.address, PERIOD_AMOUNT, THRESHOLD, Mode.AUTO, PERIODS); // agreement 1, unfunded
      await expect(submit(ctx, 1, 1, "x")).to.be.revertedWithCustomError(ctx.escrow, "InsufficientFreeBalance");
    });
  });

  describe("payout failures and reentrancy", function () {
    async function mockProducerAgreement(ctx, cfg) {
      const Mock = await ethers.getContractFactory("MockProducer");
      const mock = await Mock.deploy();
      await ctx.escrow.createAgreement(await mock.getAddress(), ctx.funder.address, PERIOD_AMOUNT, THRESHOLD, Mode.AUTO, PERIODS);
      await ctx.escrow.connect(ctx.funder).deposit(0, { value: ethers.parseEther("3") });
      await mock.configure(cfg.accept, cfg.reenterRelease || false, cfg.reenterWithdraw || false, await ctx.escrow.getAddress(), 0, 1);
      await submit(ctx, 0, 1, "a");
      return mock;
    }

    it("defers the payout instead of reverting when the producer refuses funds, and the producer can pull it later", async function () {
      const ctx = await loadFixture(deployFixture);
      const mock = await mockProducerAgreement(ctx, { accept: false });
      const liabilitiesBefore = await ctx.escrow.totalLiabilities();
      await expect(ctx.escrow.release(0, 1)).to.emit(ctx.escrow, "PayoutDeferred").withArgs(await mock.getAddress(), PERIOD_AMOUNT);
      expect((await ctx.escrow.getPeriod(0, 1)).state).to.equal(State.Released);
      expect(await ctx.escrow.pendingWithdrawals(await mock.getAddress())).to.equal(PERIOD_AMOUNT);
      // the money is still a liability of the escrow: deferred, not lost
      expect(await ctx.escrow.totalLiabilities()).to.equal(liabilitiesBefore);

      await expect(mock.pullPending(await ctx.escrow.getAddress())).to.be.reverted; // still refusing
      await mock.configure(true, false, false, await ctx.escrow.getAddress(), 0, 1);
      await mock.pullPending(await ctx.escrow.getAddress());
      expect(await ethers.provider.getBalance(await mock.getAddress())).to.equal(PERIOD_AMOUNT);
      expect(await ctx.escrow.pendingWithdrawals(await mock.getAddress())).to.equal(0);
      expect(await ctx.escrow.totalLiabilities()).to.equal(liabilitiesBefore - PERIOD_AMOUNT);
    });

    it("blocks re-entering release while the producer is being paid, and pays exactly once", async function () {
      const ctx = await loadFixture(deployFixture);
      const mock = await mockProducerAgreement(ctx, { accept: true, reenterRelease: true });
      await ctx.escrow.release(0, 1);
      expect(await mock.reentryAttempted()).to.equal(true);
      expect(await mock.reentrySucceeded()).to.equal(false);
      expect(await ethers.provider.getBalance(await mock.getAddress())).to.equal(PERIOD_AMOUNT);
      expect((await ctx.escrow.getAgreement(0)).released).to.equal(PERIOD_AMOUNT);
    });

    it("blocks re-entering withdrawPending, and the pending balance is paid once", async function () {
      const ctx = await loadFixture(deployFixture);
      const mock = await mockProducerAgreement(ctx, { accept: false });
      await ctx.escrow.release(0, 1);
      await mock.configure(true, false, true, await ctx.escrow.getAddress(), 0, 1);
      await mock.pullPending(await ctx.escrow.getAddress());
      expect(await mock.reentrySucceeded()).to.equal(false);
      expect(await ethers.provider.getBalance(await mock.getAddress())).to.equal(PERIOD_AMOUNT);
    });

    it("reverts withdrawPending when nothing is pending", async function () {
      const { escrow, stranger } = await loadFixture(deployFixture);
      await expect(escrow.connect(stranger).withdrawPending()).to.be.revertedWithCustomError(escrow, "NothingPending");
      await expect(escrow.connect(stranger).withdrawPendingTo(stranger.address)).to.be.revertedWithCustomError(escrow, "NothingPending");
    });

    it("lets an owner that refuses HBAR pull its pending payout to another account of its choice", async function () {
      const ctx = await loadFixture(deployFixture);
      const mock = await mockProducerAgreement(ctx, { accept: false });
      const escrowAddress = await ctx.escrow.getAddress();
      await ctx.escrow.release(0, 1);
      const liabilitiesBefore = await ctx.escrow.totalLiabilities();
      // still refusing funds: withdrawPending can never succeed, the recovery path must
      await expect(mock.pullPending(escrowAddress)).to.be.reverted;
      await expect(mock.pullPendingTo(escrowAddress, ethers.ZeroAddress)).to.be.reverted; // ZeroAddress
      const before = await ethers.provider.getBalance(ctx.stranger.address);
      await expect(mock.pullPendingTo(escrowAddress, ctx.stranger.address))
        .to.emit(ctx.escrow, "PendingWithdrawn").withArgs(await mock.getAddress(), ctx.stranger.address, PERIOD_AMOUNT);
      expect((await ethers.provider.getBalance(ctx.stranger.address)) - before).to.equal(PERIOD_AMOUNT);
      expect(await ctx.escrow.pendingWithdrawals(await mock.getAddress())).to.equal(0);
      expect(await ctx.escrow.totalLiabilities()).to.equal(liabilitiesBefore - PERIOD_AMOUNT);
    });

    it("never lets anyone else, the admin included, move someone's pending payout", async function () {
      const ctx = await loadFixture(deployFixture);
      const mock = await mockProducerAgreement(ctx, { accept: false });
      await ctx.escrow.release(0, 1);
      await expect(ctx.escrow.connect(ctx.admin).withdrawPendingTo(ctx.admin.address)).to.be.revertedWithCustomError(ctx.escrow, "NothingPending");
      await expect(ctx.escrow.connect(ctx.stranger).withdrawPendingTo(ctx.stranger.address)).to.be.revertedWithCustomError(ctx.escrow, "NothingPending");
      await expect(ctx.escrow.withdrawExcess(1)).to.be.revertedWithCustomError(ctx.escrow, "ExceedsExcess");
      expect(await ctx.escrow.pendingWithdrawals(await mock.getAddress())).to.equal(PERIOD_AMOUNT);
    });
  });

  describe("admin powers are bounded", function () {
    it("lets the admin withdraw only the excess above the liabilities", async function () {
      const ctx = await loadFixture(deployFixture);
      await autoAgreement(ctx);
      const escrowAddress = await ctx.escrow.getAddress();
      await expect(ctx.escrow.withdrawExcess(0)).to.be.revertedWithCustomError(ctx.escrow, "ZeroValue");
      await expect(ctx.escrow.withdrawExcess(1)).to.be.revertedWithCustomError(ctx.escrow, "ExceedsExcess");
      // simulate a forced transfer that adds a surplus the accounting does not know about
      const balance = await ethers.provider.getBalance(escrowAddress);
      await network.provider.send("hardhat_setBalance", [escrowAddress, "0x" + (balance + 10n).toString(16)]);
      await expect(ctx.escrow.connect(ctx.stranger).withdrawExcess(10)).to.be.revertedWithCustomError(ctx.escrow, "NotAdmin");
      await expect(ctx.escrow.withdrawExcess(11)).to.be.revertedWithCustomError(ctx.escrow, "ExceedsExcess");
      await expect(ctx.escrow.withdrawExcess(10)).to.emit(ctx.escrow, "ExcessWithdrawn").withArgs(ctx.admin.address, 10);
      expect(await ethers.provider.getBalance(escrowAddress)).to.equal(await ctx.escrow.totalLiabilities());
    });

    it("refunds only free balance to the funder, never funds committed to an approved period", async function () {
      const ctx = await loadFixture(deployFixture);
      await autoAgreement(ctx, PERIOD_AMOUNT * 3n);
      await submit(ctx, 0, 1, "a"); // commits one period
      await expect(ctx.escrow.connect(ctx.stranger).refund(0, 1)).to.be.revertedWithCustomError(ctx.escrow, "NotAdmin");
      await expect(ctx.escrow.refund(0, PERIOD_AMOUNT * 2n + 1n)).to.be.revertedWithCustomError(ctx.escrow, "ExceedsFree");
      const before = await ethers.provider.getBalance(ctx.funder.address);
      await expect(ctx.escrow.refund(0, PERIOD_AMOUNT * 2n)).to.emit(ctx.escrow, "Refunded").withArgs(0, ctx.funder.address, PERIOD_AMOUNT * 2n);
      expect((await ethers.provider.getBalance(ctx.funder.address)) - before).to.equal(PERIOD_AMOUNT * 2n);
      await ctx.escrow.release(0, 1); // the committed period is still payable
      expect((await ctx.escrow.getAgreement(0)).released).to.equal(PERIOD_AMOUNT);
    });

    it("rejects a zero refund and a refund before any deposit", async function () {
      const ctx = await loadFixture(deployFixture);
      await ctx.escrow.createAgreement(ctx.producer.address, ctx.funder.address, PERIOD_AMOUNT, THRESHOLD, Mode.AUTO, PERIODS);
      await expect(ctx.escrow.refund(0, 0)).to.be.revertedWithCustomError(ctx.escrow, "ZeroValue");
      await expect(ctx.escrow.refund(0, 1)).to.be.revertedWithCustomError(ctx.escrow, "ExceedsFree");
    });

    it("closes a manager-rejected or in-review period without payment, but never an approved one", async function () {
      const ctx = await loadFixture(deployFixture);
      await hybridAgreement(ctx);
      await submit(ctx, 0, 1, "low"); // PendingApproval
      await ctx.escrow.connect(ctx.financialManager).reject(0, 1, await hashOf(ctx.escrow, 0, 1)); // Rejected by the manager
      await submit(ctx, 0, 2, "ok");
      await ctx.escrow.connect(ctx.financialManager).approve(0, 2, await hashOf(ctx.escrow, 0, 2)); // Approved
      await expect(ctx.escrow.connect(ctx.stranger).closeNoPay(0, 1)).to.be.revertedWithCustomError(ctx.escrow, "NotAdmin");
      await expect(ctx.escrow.closeNoPay(0, 2)).to.be.revertedWithCustomError(ctx.escrow, "InvalidState");
      await expect(ctx.escrow.closeNoPay(0, 1)).to.emit(ctx.escrow, "ClosedNoPay").withArgs(0, 1);
      expect((await ctx.escrow.getPeriod(0, 1)).state).to.equal(State.ClosedNoPay);
      await expect(submit(ctx, 0, 1, "again")).to.be.revertedWithCustomError(ctx.escrow, "InvalidState"); // terminal
    });
  });

  describe("pause", function () {
    it("lets only the admin pause, and blocks deposits, batches, approvals and releases while paused", async function () {
      const ctx = await loadFixture(deployFixture);
      await hybridAgreement(ctx);
      await submit(ctx, 0, 1, "a");
      await expect(ctx.escrow.connect(ctx.stranger).pause()).to.be.revertedWithCustomError(ctx.escrow, "NotAdmin");
      await ctx.escrow.pause();
      await expect(ctx.escrow.connect(ctx.funder).deposit(0, { value: 1 })).to.be.revertedWithCustomError(ctx.escrow, "ContractPaused");
      await expect(submit(ctx, 0, 2, "b")).to.be.revertedWithCustomError(ctx.escrow, "ContractPaused");
      await expect(ctx.escrow.connect(ctx.financialManager).approve(0, 1, await hashOf(ctx.escrow, 0, 1))).to.be.revertedWithCustomError(ctx.escrow, "ContractPaused");
      await expect(ctx.escrow.release(0, 1)).to.be.revertedWithCustomError(ctx.escrow, "ContractPaused");
      await ctx.escrow.unpause();
      await ctx.escrow.connect(ctx.financialManager).approve(0, 1, await hashOf(ctx.escrow, 0, 1));
    });
  });

  describe("admin hand-over (two steps)", function () {
    it("requires the proposed account to accept, and the old admin loses its rights", async function () {
      const ctx = await loadFixture(deployFixture);
      await expect(ctx.escrow.connect(ctx.stranger).proposeAdmin(ctx.newAdmin.address)).to.be.revertedWithCustomError(ctx.escrow, "NotAdmin");
      await expect(ctx.escrow.proposeAdmin(ethers.ZeroAddress)).to.be.revertedWithCustomError(ctx.escrow, "ZeroAddress");
      await ctx.escrow.proposeAdmin(ctx.newAdmin.address);
      await expect(ctx.escrow.connect(ctx.stranger).acceptAdmin()).to.be.revertedWithCustomError(ctx.escrow, "NotPendingAdmin");
      expect(await ctx.escrow.admin()).to.equal(ctx.admin.address); // nothing changed yet
      await expect(ctx.escrow.connect(ctx.newAdmin).acceptAdmin()).to.emit(ctx.escrow, "AdminChanged").withArgs(ctx.admin.address, ctx.newAdmin.address);
      await expect(ctx.escrow.createAgreement(ctx.producer.address, ctx.funder.address, PERIOD_AMOUNT, THRESHOLD, Mode.AUTO, PERIODS)).to.be.revertedWithCustomError(ctx.escrow, "NotAdmin");
      await ctx.escrow.connect(ctx.newAdmin).createAgreement(ctx.producer.address, ctx.funder.address, PERIOD_AMOUNT, THRESHOLD, Mode.AUTO, PERIODS);
    });

    it("lets only the admin change the financial manager and the approval window", async function () {
      const ctx = await loadFixture(deployFixture);
      await expect(ctx.escrow.connect(ctx.stranger).setFinancialManager(ctx.stranger.address)).to.be.revertedWithCustomError(ctx.escrow, "NotAdmin");
      await expect(ctx.escrow.setFinancialManager(ethers.ZeroAddress)).to.be.revertedWithCustomError(ctx.escrow, "ZeroAddress");
      await ctx.escrow.setFinancialManager(ctx.stranger.address);
      expect(await ctx.escrow.financialManager()).to.equal(ctx.stranger.address);
      await expect(ctx.escrow.connect(ctx.stranger).setApprovalWindow(10)).to.be.revertedWithCustomError(ctx.escrow, "NotAdmin");
      await expect(ctx.escrow.setApprovalWindow(0)).to.be.revertedWithCustomError(ctx.escrow, "InvalidParams");
      await ctx.escrow.setApprovalWindow(10);
      expect(await ctx.escrow.approvalWindow()).to.equal(10);
    });
  });

  describe("accounting invariants", function () {
    it("keeps balance >= liabilities and per-agreement bookkeeping consistent over a mixed sequence", async function () {
      const ctx = await loadFixture(deployFixture);
      const escrowAddress = await ctx.escrow.getAddress();
      const Mock = await ethers.getContractFactory("MockProducer");
      const refusing = await Mock.deploy(); // refuses funds: forces deferred payouts into the sequence

      await ctx.escrow.createAgreement(ctx.producer.address, ctx.funder.address, PERIOD_AMOUNT, THRESHOLD, Mode.AUTO, PERIODS); // 0
      await ctx.escrow.createAgreement(await refusing.getAddress(), ctx.stranger.address, PERIOD_AMOUNT, THRESHOLD, Mode.HYBRID, PERIODS); // 1
      await ctx.escrow.connect(ctx.funder).deposit(0, { value: PERIOD_AMOUNT * 4n });
      await ctx.escrow.connect(ctx.stranger).deposit(1, { value: PERIOD_AMOUNT * 3n });

      async function check() {
        const liabilities = await ctx.escrow.totalLiabilities();
        expect(await ethers.provider.getBalance(escrowAddress)).to.be.gte(liabilities);
        let sum = 0n;
        for (const id of [0, 1]) {
          const a = await ctx.escrow.getAgreement(id);
          expect(a.released + a.refunded).to.be.lte(a.deposited);
          expect(a.committed).to.be.lte(a.deposited - a.released - a.refunded);
          sum += a.deposited - a.released - a.refunded;
        }
        sum += await ctx.escrow.pendingWithdrawals(await refusing.getAddress());
        sum += await ctx.escrow.pendingWithdrawals(ctx.producer.address);
        expect(sum).to.equal(liabilities);
      }

      await check();
      await submit(ctx, 0, 1, "p0-1"); await check();
      await submit(ctx, 0, 2, "p0-2", 20); await check(); // below threshold
      await submit(ctx, 1, 1, "p1-1"); await check(); // pending approval
      await ctx.escrow.connect(ctx.financialManager).approve(1, 1, await hashOf(ctx.escrow, 1, 1)); await check();
      await ctx.escrow.release(0, 1); await check();
      await ctx.escrow.release(1, 1); await check(); // deferred payout
      await submit(ctx, 0, 3, "p0-3"); await check();
      await ctx.escrow.refund(0, PERIOD_AMOUNT); await check();
      await ctx.escrow.release(0, 3); await check();
      await ctx.escrow.refund(1, PERIOD_AMOUNT); await check();
    });
  });
});
