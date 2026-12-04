const { expect } = require("chai");
const { ethers, artifacts } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");
const crypto = require("crypto");

// Source drift guard. The runtime bytecode of the gate, with the immutable values (escrow address, max
// validity) zeroed and the CBOR metadata suffix removed, hashes to this value. If the source under
// contracts/ changes, this test fails and the new hash must be reviewed and pinned together with the
// one in backend/src/scripts/lib/testnetDeploy.ts. History: the v3.1 gate (testnet 0.0.11181592, verified
// on Sourcify) hashed to cb176b34474fd2cb4d4cce9740062a3bb67b21f5ed3a760425651a383f7e30c1; v3.2 adds
// reopen(), passes the audit hash to approve and reject, and names its licence, so it is a new source.
const DEPLOYED_GATE_BODY_SHA256 = "dbe71b5b2d770ba4557af56981197da489e99c5c5eaf7b6351b633b9eff10e7f";

const THRESHOLD = 70;
const PERIOD_AMOUNT = ethers.parseEther("1");
const APPROVAL_WINDOW = 24 * 60 * 60;
const MAX_VALIDITY = 90 * 24 * 60 * 60;
const State = { PendingApproval: 1n, Approved: 2n, Released: 3n, Rejected: 4n, InReview: 5n, ClosedNoPay: 6n, BelowThreshold: 7n, Reopened: 8n };
const Mode = { AUTO: 0, HYBRID: 1 };
const PERIODS = 50;
const MANAGER_DELAY = 24 * 60 * 60;
async function hashOf(escrow, agreementId, periodId) {
  return (await escrow.getPeriod(agreementId, periodId)).auditHash;
}

const Kind = { HUMAN: 1, AGENT: 2 };
const Verdict = { APPROVE: 1, REJECT: 2 };
const Review = { RESUBMIT: 1, CLOSE_NO_PAY: 2 };
const MANDATE = ethers.id("mandate-1");
const EVIDENCE = ethers.id("evidence");

const hash = (label) => ethers.keccak256(ethers.toUtf8Bytes(label));

async function terms(overrides = {}) {
  const now = BigInt(await time.latest());
  return {
    validFrom: now,
    validUntil: now + 30n * 24n * 60n * 60n,
    quorum: 1,
    allAgreements: true,
    allowApprove: true,
    allowReject: true,
    allowReview: true,
    hasAutonomyLimit: false,
    autonomyLimit: 0,
    ...overrides,
  };
}

async function fixture() {
  const [admin, oracle, producer, funder, d1, d2, d3, agent, stranger, newAdmin] = await ethers.getSigners();
  const oracleManager = await (await ethers.getContractFactory("OracleManager")).deploy();
  await oracleManager.authorizeOracle(oracle.address);
  // The escrow starts with a placeholder financial manager; the admin hands it to the gate once the gate exists.
  const escrow = await (await ethers.getContractFactory("PESEscrowV3")).deploy(await oracleManager.getAddress(), admin.address, admin.address, APPROVAL_WINDOW, MANAGER_DELAY);
  const gate = await (await ethers.getContractFactory("CoorReMandateGate")).deploy(await escrow.getAddress(), MAX_VALIDITY);
  await escrow.setFinancialManager(await gate.getAddress());
  return { escrow, gate, oracleManager, admin, oracle, producer, funder, d1, d2, d3, agent, stranger, newAdmin };
}

async function hybrid(ctx, funding = ethers.parseEther("5")) {
  const id = await ctx.escrow.agreementCount();
  await ctx.escrow.createAgreement(ctx.producer.address, ctx.funder.address, PERIOD_AMOUNT, THRESHOLD, Mode.HYBRID, PERIODS);
  await ctx.escrow.connect(ctx.funder).deposit(id, { value: funding });
  return id;
}

async function register(ctx, t, delegates, kinds, ids = []) {
  return ctx.gate.registerMandate(MANDATE, t, delegates.map((d) => d.address), kinds, ids);
}

function decide(ctx, signer, id, period, label, verdict = Verdict.APPROVE) {
  return ctx.gate.connect(signer).decide(MANDATE, id, period, hash(label), verdict, EVIDENCE);
}

async function expectInvariants(ctx, ids) {
  let sum = 0n;
  for (const id of ids) {
    const a = await ctx.escrow.getAgreement(id);
    const free = await ctx.escrow.freeBalance(id);
    expect(a.deposited).to.equal(a.released + a.refunded + a.committed + free);
    sum += a.deposited - a.released - a.refunded;
  }
  expect(await ctx.escrow.totalLiabilities()).to.be.gte(sum);
  expect(await ethers.provider.getBalance(await ctx.escrow.getAddress())).to.be.gte(await ctx.escrow.totalLiabilities());
}

describe("CoorReMandateGate", function () {
  describe("source integrity", function () {
    it("compiles to the pinned executable bytecode", async function () {
      // solidity-coverage instruments the source, so the bytecode cannot match during a coverage run.
      if (require("hardhat").__SOLIDITY_COVERAGE_RUNNING) this.skip();
      const art = await artifacts.readArtifact("CoorReMandateGate");
      const info = await artifacts.getBuildInfo("contracts/CoorReMandateGate.sol:CoorReMandateGate");
      const refs = info.output.contracts["contracts/CoorReMandateGate.sol"].CoorReMandateGate.evm.deployedBytecode.immutableReferences;
      const chars = art.deployedBytecode.replace(/^0x/, "").toLowerCase().split("");
      for (const list of Object.values(refs)) for (const r of list) for (let i = r.start * 2; i < (r.start + r.length) * 2; i++) chars[i] = "0";
      const masked = chars.join("");
      const metaLength = parseInt(masked.slice(-4), 16);
      const body = masked.slice(0, masked.length - (metaLength + 2) * 2);
      expect(crypto.createHash("sha256").update(body, "hex").digest("hex")).to.equal(DEPLOYED_GATE_BODY_SHA256);
    });

    it("exposes the registered mandate exactly as registered", async function () {
      const ctx = await loadFixture(fixture);
      const t = await terms({ quorum: 1, allowReview: false });
      await register(ctx, t, [ctx.d1], [Kind.HUMAN]);
      const m = await ctx.gate.getMandate(MANDATE);
      expect(m.registered).to.equal(true);
      expect(m.revoked).to.equal(false);
      expect(m.issuer).to.equal(ctx.admin.address);
      expect(m.terms.validUntil).to.equal(t.validUntil);
      expect(m.terms.allowReview).to.equal(false);
      expect(await ctx.gate.delegateKind(MANDATE, ctx.d1.address)).to.equal(Kind.HUMAN);
      expect(await ctx.gate.delegateKind(MANDATE, ctx.stranger.address)).to.equal(0);
    });

    it("is bound to one escrow for life and refuses a zero escrow or validity", async function () {
      const { gate, escrow } = await loadFixture(fixture);
      expect(await gate.escrow()).to.equal(await escrow.getAddress());
      const Gate = await ethers.getContractFactory("CoorReMandateGate");
      await expect(Gate.deploy(ethers.ZeroAddress, MAX_VALIDITY)).to.be.revertedWithCustomError(Gate, "ZeroAddress");
      await expect(Gate.deploy(await escrow.getAddress(), 0)).to.be.revertedWithCustomError(Gate, "InvalidTerms");
    });
  });

  describe("end to end with the corrected escrow", function () {
    it("approve path: delegate decision approves, release pays the producer, accounting holds", async function () {
      const ctx = await loadFixture(fixture);
      const id = await hybrid(ctx);
      await register(ctx, await terms(), [ctx.d1], [Kind.HUMAN]);
      await ctx.escrow.connect(ctx.oracle).submitBatch(id, 1, hash("p1"), 90, 1);
      expect((await ctx.escrow.getPeriod(id, 1)).state).to.equal(State.PendingApproval);

      await expect(decide(ctx, ctx.d1, id, 1, "p1"))
        .to.emit(ctx.gate, "DecisionAnchored")
        .and.to.emit(ctx.escrow, "PeriodApproved");
      expect((await ctx.escrow.getPeriod(id, 1)).state).to.equal(State.Approved);

      await expect(ctx.escrow.release(id, 1)).to.changeEtherBalance(ctx.producer, PERIOD_AMOUNT);
      expect((await ctx.escrow.getPeriod(id, 1)).state).to.equal(State.Released);
      await expectInvariants(ctx, [id]);
    });

    it("reject path: the manager rejection is final for that score, and a new score goes back to the delegates", async function () {
      const ctx = await loadFixture(fixture);
      const id = await hybrid(ctx);
      await register(ctx, await terms(), [ctx.d1], [Kind.HUMAN]);
      await ctx.escrow.connect(ctx.oracle).submitBatch(id, 1, hash("p1"), 90, 1);
      await decide(ctx, ctx.d1, id, 1, "p1", Verdict.REJECT);
      expect((await ctx.escrow.getPeriod(id, 1)).state).to.equal(State.Rejected);
      await expect(decide(ctx, ctx.d1, id, 1, "p1")).to.be.revertedWithCustomError(ctx.gate, "PeriodNotPending");

      await ctx.escrow.connect(ctx.oracle).submitBatch(id, 1, hash("p1-resubmitted"), 85, 1);
      expect((await ctx.escrow.getPeriod(id, 1)).state).to.equal(State.PendingApproval);
      await decide(ctx, ctx.d1, id, 1, "p1-resubmitted");
      expect((await ctx.escrow.getPeriod(id, 1)).state).to.equal(State.Approved);
      await expectInvariants(ctx, [id]);
    });

    it("below-threshold path: the score is final and no delegate can turn it into a payment", async function () {
      const ctx = await loadFixture(fixture);
      const id = await hybrid(ctx);
      await register(ctx, await terms(), [ctx.d1], [Kind.HUMAN]);
      await ctx.escrow.connect(ctx.oracle).submitBatch(id, 1, hash("low"), 50, 1);
      expect((await ctx.escrow.getPeriod(id, 1)).state).to.equal(State.BelowThreshold);
      await expect(decide(ctx, ctx.d1, id, 1, "low")).to.be.revertedWithCustomError(ctx.gate, "PeriodNotPending");
      await expect(ctx.escrow.connect(ctx.oracle).submitBatch(id, 1, hash("low-again"), 95, 1)).to.be.reverted;
      await expectInvariants(ctx, [id]);
    });

    it("an approval on a deactivated agreement reverts and leaves no vote behind", async function () {
      const ctx = await loadFixture(fixture);
      const id = await hybrid(ctx);
      await register(ctx, await terms(), [ctx.d1], [Kind.HUMAN]);
      await ctx.escrow.connect(ctx.oracle).submitBatch(id, 1, hash("p1"), 90, 1);
      await ctx.escrow.deactivateAgreement(id);
      await expect(decide(ctx, ctx.d1, id, 1, "p1")).to.be.revertedWithCustomError(ctx.escrow, "AgreementInactive");
      const periodKey = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["uint256", "uint256", "bytes32"], [id, 1, hash("p1")]));
      expect(await ctx.gate.executed(periodKey)).to.equal(false);
    });

    it("review after expiry: only human delegates record it, and the admin closes without payment", async function () {
      const ctx = await loadFixture(fixture);
      const id = await hybrid(ctx);
      await register(ctx, await terms(), [ctx.d1, ctx.agent], [Kind.HUMAN, Kind.AGENT]);
      await ctx.escrow.connect(ctx.oracle).submitBatch(id, 1, hash("p1"), 90, 1);
      await time.increase(APPROVAL_WINDOW + 1);
      await expect(decide(ctx, ctx.d1, id, 1, "p1")).to.be.revertedWithCustomError(ctx.gate, "DeadlinePassed");
      await ctx.escrow.expire(id, 1);
      expect((await ctx.escrow.getPeriod(id, 1)).state).to.equal(State.InReview);
      await expect(ctx.gate.connect(ctx.agent).recordReview(MANDATE, id, 1, hash("p1"), Review.CLOSE_NO_PAY, EVIDENCE)).to.be.revertedWithCustomError(ctx.gate, "UnauthorizedActor");
      await expect(ctx.gate.connect(ctx.d1).recordReview(MANDATE, id, 1, hash("p1"), Review.CLOSE_NO_PAY, EVIDENCE)).to.emit(ctx.gate, "ReviewRecorded");
      await ctx.escrow.closeNoPay(id, 1);
      expect((await ctx.escrow.getPeriod(id, 1)).state).to.equal(State.ClosedNoPay);
      await expectInvariants(ctx, [id]);
    });
  });

  describe("attacker cases", function () {
    async function pending(overrides = {}, delegates, kinds) {
      const ctx = await loadFixture(fixture);
      const id = await hybrid(ctx);
      await register(ctx, await terms(overrides), delegates ? delegates(ctx) : [ctx.d1, ctx.d2, ctx.d3], kinds ?? [Kind.HUMAN, Kind.HUMAN, Kind.HUMAN]);
      await ctx.escrow.connect(ctx.oracle).submitBatch(id, 1, hash("p1"), 90, 1);
      return { ctx, id };
    }

    it("only the escrow admin registers mandates", async function () {
      const ctx = await loadFixture(fixture);
      await expect(ctx.gate.connect(ctx.stranger).registerMandate(MANDATE, await terms(), [ctx.d1.address], [Kind.HUMAN], [])).to.be.revertedWithCustomError(ctx.gate, "NotIssuer");
    });

    it("a mandate id cannot be registered twice, and invalid terms are refused", async function () {
      const ctx = await loadFixture(fixture);
      await register(ctx, await terms(), [ctx.d1], [Kind.HUMAN]);
      await expect(register(ctx, await terms(), [ctx.d2], [Kind.HUMAN])).to.be.revertedWithCustomError(ctx.gate, "MandateExists");
      const other = ethers.id("mandate-2");
      const t = await terms();
      await expect(ctx.gate.registerMandate(other, { ...t, quorum: 2 }, [ctx.d1.address], [Kind.HUMAN], [])).to.be.revertedWithCustomError(ctx.gate, "InvalidTerms");
      await expect(ctx.gate.registerMandate(other, { ...t, validUntil: t.validFrom + BigInt(MAX_VALIDITY) + 1n }, [ctx.d1.address], [Kind.HUMAN], [])).to.be.revertedWithCustomError(ctx.gate, "InvalidTerms");
      await expect(ctx.gate.registerMandate(other, t, [ctx.d1.address, ctx.d1.address], [Kind.HUMAN, Kind.HUMAN], [])).to.be.revertedWithCustomError(ctx.gate, "InvalidTerms");
      await expect(ctx.gate.registerMandate(other, { ...t, allAgreements: false }, [ctx.d1.address], [Kind.HUMAN], [])).to.be.revertedWithCustomError(ctx.gate, "InvalidTerms");
    });

    it("refuses every malformed mandate registration", async function () {
      const ctx = await loadFixture(fixture);
      const t = await terms();
      const id = ethers.id("bad");
      const d = [ctx.d1.address];
      const H = [Kind.HUMAN];
      const now = BigInt(await time.latest());
      const cases = [
        [ethers.ZeroHash, t, d, H, [], "InvalidTerms"],
        [id, { ...t, validFrom: t.validUntil }, d, H, [], "InvalidTerms"],
        [id, { ...t, validFrom: now - 10n, validUntil: now - 1n }, d, H, [], "InvalidTerms"],
        [id, { ...t, validFrom: now - 2n * 24n * 3600n }, d, H, [], "InvalidTerms"],
        [id, { ...t, allowApprove: false, allowReject: false, allowReview: false }, d, H, [], "InvalidTerms"],
        [id, t, [], [], [], "InvalidTerms"],
        [id, t, d, [Kind.HUMAN, Kind.HUMAN], [], "InvalidTerms"],
        [id, { ...t, quorum: 0 }, d, H, [], "InvalidTerms"],
        [id, { ...t, autonomyLimit: 1 }, d, H, [], "InvalidTerms"],
        [id, { ...t, allAgreements: true }, d, H, [0], "InvalidTerms"],
        [id, t, [ethers.ZeroAddress], H, [], "ZeroAddress"],
        [id, t, d, [3], [], "InvalidTerms"],
        [id, t, Array.from({ length: 21 }, (_, i) => ethers.getAddress("0x" + (i + 1).toString(16).padStart(40, "0"))), Array(21).fill(Kind.HUMAN), [], "InvalidTerms"],
        [id, { ...t, allAgreements: false }, d, H, Array.from({ length: 101 }, (_, i) => i), "InvalidTerms"],
      ];
      for (const [mid, tt, dels, kinds, ids, err] of cases) {
        await expect(ctx.gate.registerMandate(mid, tt, dels, kinds, ids)).to.be.revertedWithCustomError(ctx.gate, err);
      }
    });

    it("only the issuer or the escrow admin revokes, and an unknown mandate cannot be revoked or used", async function () {
      const { ctx, id } = await pending();
      await expect(ctx.gate.connect(ctx.stranger).revokeMandate(MANDATE)).to.be.revertedWithCustomError(ctx.gate, "NotIssuer");
      const unknown = ethers.id("unknown");
      await expect(ctx.gate.revokeMandate(unknown)).to.be.revertedWithCustomError(ctx.gate, "UnknownMandate");
      await expect(ctx.gate.connect(ctx.d1).decide(unknown, id, 1, hash("p1"), Verdict.APPROVE, EVIDENCE)).to.be.revertedWithCustomError(ctx.gate, "UnknownMandate");
    });

    it("a mandate is not active before its start", async function () {
      const ctx = await loadFixture(fixture);
      const id = await hybrid(ctx);
      const now = BigInt(await time.latest());
      await register(ctx, await terms({ validFrom: now + 3600n, validUntil: now + 7200n }), [ctx.d1], [Kind.HUMAN]);
      await ctx.escrow.connect(ctx.oracle).submitBatch(id, 1, hash("p1"), 90, 1);
      await expect(decide(ctx, ctx.d1, id, 1, "p1")).to.be.revertedWithCustomError(ctx.gate, "MandateNotActive");
    });

    it("a mandate that does not allow approval cannot approve", async function () {
      const { ctx, id } = await pending({ allowApprove: false });
      await expect(decide(ctx, ctx.d1, id, 1, "p1")).to.be.revertedWithCustomError(ctx.gate, "OutOfScope");
    });

    it("an agent delegate approves within its autonomy limit", async function () {
      const { ctx, id } = await pending({ hasAutonomyLimit: true, autonomyLimit: PERIOD_AMOUNT }, (c) => [c.agent], [Kind.AGENT]);
      await decide(ctx, ctx.agent, id, 1, "p1");
      expect((await ctx.escrow.getPeriod(id, 1)).state).to.equal(State.Approved);
    });

    it("an agent without an autonomy limit cannot approve", async function () {
      const { ctx, id } = await pending({}, (c) => [c.agent], [Kind.AGENT]);
      await expect(decide(ctx, ctx.agent, id, 1, "p1")).to.be.revertedWithCustomError(ctx.gate, "MandateExceeded");
    });

    it("refuses every malformed review", async function () {
      const ctx = await loadFixture(fixture);
      const inReview = await hybrid(ctx);
      const pendingId = await hybrid(ctx);
      await ctx.escrow.createAgreement(ctx.producer.address, ctx.funder.address, PERIOD_AMOUNT, THRESHOLD, Mode.AUTO, PERIODS);
      const autoId = (await ctx.escrow.agreementCount()) - 1n;
      await register(ctx, await terms(), [ctx.d1, ctx.oracle], [Kind.HUMAN, Kind.HUMAN]);
      await ctx.escrow.connect(ctx.oracle).submitBatch(inReview, 1, hash("r1"), 90, 1);
      await ctx.escrow.connect(ctx.oracle).submitBatch(pendingId, 1, hash("r2"), 90, 1);
      await time.increase(APPROVAL_WINDOW + 1);
      await ctx.escrow.expire(inReview, 1);
      const review = (s, id, label, outcome = Review.RESUBMIT) => ctx.gate.connect(s).recordReview(MANDATE, id, 1, hash(label), outcome, EVIDENCE);
      await expect(review(ctx.stranger, inReview, "r1")).to.be.revertedWithCustomError(ctx.gate, "UnauthorizedActor");
      await expect(review(ctx.d1, inReview, "r1", 3)).to.be.revertedWithCustomError(ctx.gate, "InvalidVerdict");
      await expect(review(ctx.d1, autoId, "r1")).to.be.revertedWithCustomError(ctx.gate, "OutOfScope");
      await expect(review(ctx.d1, pendingId, "r2")).to.be.revertedWithCustomError(ctx.gate, "PeriodNotInReview");
      await expect(review(ctx.d1, inReview, "other")).to.be.revertedWithCustomError(ctx.gate, "AuditHashMismatch");
      await expect(review(ctx.oracle, inReview, "r1")).to.be.revertedWithCustomError(ctx.gate, "SubmitterCannotDecide");
      await expect(review(ctx.d1, inReview, "r1")).to.emit(ctx.gate, "ReviewRecorded");
    });

    it("a review needs a mandate that allows it and covers the agreement", async function () {
      const ctx = await loadFixture(fixture);
      const a = await hybrid(ctx);
      const b = await hybrid(ctx);
      await register(ctx, await terms({ allowReview: false, allAgreements: false }), [ctx.d1], [Kind.HUMAN], [a]);
      const other = ethers.id("mandate-review");
      await ctx.gate.registerMandate(other, await terms({ allAgreements: false }), [ctx.d1.address], [Kind.HUMAN], [a]);
      for (const id of [a, b]) await ctx.escrow.connect(ctx.oracle).submitBatch(id, 1, hash(`s${id}`), 90, 1);
      await time.increase(APPROVAL_WINDOW + 1);
      for (const id of [a, b]) await ctx.escrow.expire(id, 1);
      await expect(ctx.gate.connect(ctx.d1).recordReview(MANDATE, a, 1, hash(`s${a}`), Review.RESUBMIT, EVIDENCE)).to.be.revertedWithCustomError(ctx.gate, "OutOfScope");
      await expect(ctx.gate.connect(ctx.d1).recordReview(other, b, 1, hash(`s${b}`), Review.RESUBMIT, EVIDENCE)).to.be.revertedWithCustomError(ctx.gate, "OutOfScope");
    });

    it("someone who is not a delegate cannot decide", async function () {
      const { ctx, id } = await pending();
      await expect(decide(ctx, ctx.stranger, id, 1, "p1")).to.be.revertedWithCustomError(ctx.gate, "UnauthorizedActor");
    });

    it("the same delegate cannot vote twice, and nobody can decide an executed period again", async function () {
      const { ctx, id } = await pending({ quorum: 2 });
      await decide(ctx, ctx.d1, id, 1, "p1");
      await expect(decide(ctx, ctx.d1, id, 1, "p1")).to.be.revertedWithCustomError(ctx.gate, "AlreadyDecided");
      await decide(ctx, ctx.d2, id, 1, "p1");
      expect((await ctx.escrow.getPeriod(id, 1)).state).to.equal(State.Approved);
      await expect(decide(ctx, ctx.d3, id, 1, "p1")).to.be.revertedWithCustomError(ctx.gate, "PeriodNotPending");
    });

    it("quorum counts each verdict on its own: one approve and one reject execute nothing", async function () {
      const { ctx, id } = await pending({ quorum: 2 });
      await decide(ctx, ctx.d1, id, 1, "p1", Verdict.APPROVE);
      await decide(ctx, ctx.d2, id, 1, "p1", Verdict.REJECT);
      expect((await ctx.escrow.getPeriod(id, 1)).state).to.equal(State.PendingApproval);
      await decide(ctx, ctx.d3, id, 1, "p1", Verdict.APPROVE);
      expect((await ctx.escrow.getPeriod(id, 1)).state).to.equal(State.Approved);
    });

    it("a revoked mandate stops working at once", async function () {
      const { ctx, id } = await pending();
      await ctx.gate.revokeMandate(MANDATE);
      await expect(decide(ctx, ctx.d1, id, 1, "p1")).to.be.revertedWithCustomError(ctx.gate, "MandateNotActive");
      await expect(ctx.gate.revokeMandate(MANDATE)).to.be.revertedWithCustomError(ctx.gate, "MandateNotActive");
    });

    it("an expired mandate stops working", async function () {
      const ctx = await loadFixture(fixture);
      const id = await hybrid(ctx);
      const t = await terms();
      await register(ctx, { ...t, validUntil: t.validFrom + 3600n }, [ctx.d1], [Kind.HUMAN]);
      await time.increase(3601);
      await ctx.escrow.connect(ctx.oracle).submitBatch(id, 1, hash("p1"), 90, 1);
      await expect(decide(ctx, ctx.d1, id, 1, "p1")).to.be.revertedWithCustomError(ctx.gate, "MandateNotActive");
    });

    it("a mandate issued by a former admin stops working when the escrow admin changes", async function () {
      const { ctx, id } = await pending();
      await ctx.escrow.proposeAdmin(ctx.newAdmin.address);
      await ctx.escrow.connect(ctx.newAdmin).acceptAdmin();
      await expect(decide(ctx, ctx.d1, id, 1, "p1")).to.be.revertedWithCustomError(ctx.gate, "IssuerNotAdmin");
    });

    it("an agreement outside the mandate scope cannot be decided", async function () {
      const ctx = await loadFixture(fixture);
      const inScope = await hybrid(ctx);
      const outOfScope = await hybrid(ctx);
      await register(ctx, await terms({ allAgreements: false }), [ctx.d1], [Kind.HUMAN], [inScope]);
      await ctx.escrow.connect(ctx.oracle).submitBatch(outOfScope, 1, hash("x"), 90, 1);
      await expect(decide(ctx, ctx.d1, outOfScope, 1, "x")).to.be.revertedWithCustomError(ctx.gate, "OutOfScope");
    });

    it("an AUTO agreement is never decided through the gate", async function () {
      const ctx = await loadFixture(fixture);
      await ctx.escrow.createAgreement(ctx.producer.address, ctx.funder.address, PERIOD_AMOUNT, THRESHOLD, Mode.AUTO, PERIODS);
      await register(ctx, await terms(), [ctx.d1], [Kind.HUMAN]);
      await expect(decide(ctx, ctx.d1, 0, 1, "p1")).to.be.revertedWithCustomError(ctx.gate, "OutOfScope");
    });

    it("a decision about a different score (audit hash) is refused", async function () {
      const { ctx, id } = await pending();
      await expect(decide(ctx, ctx.d1, id, 1, "not-the-submitted-batch")).to.be.revertedWithCustomError(ctx.gate, "AuditHashMismatch");
    });

    it("the oracle that submitted the score cannot decide it, even as a delegate", async function () {
      const ctx = await loadFixture(fixture);
      const id = await hybrid(ctx);
      await register(ctx, await terms(), [ctx.oracle], [Kind.HUMAN]);
      await ctx.escrow.connect(ctx.oracle).submitBatch(id, 1, hash("p1"), 90, 1);
      await expect(decide(ctx, ctx.oracle, id, 1, "p1")).to.be.revertedWithCustomError(ctx.gate, "SubmitterCannotDecide");
    });

    it("an agent delegate cannot reject, and cannot approve above its autonomy limit", async function () {
      const { ctx, id } = await pending({ hasAutonomyLimit: true, autonomyLimit: PERIOD_AMOUNT - 1n }, (c) => [c.agent], [Kind.AGENT]);
      await expect(decide(ctx, ctx.agent, id, 1, "p1", Verdict.REJECT)).to.be.revertedWithCustomError(ctx.gate, "UnauthorizedActor");
      await expect(decide(ctx, ctx.agent, id, 1, "p1")).to.be.revertedWithCustomError(ctx.gate, "MandateExceeded");
    });

    it("a mandate that does not allow rejection cannot reject", async function () {
      const { ctx, id } = await pending({ allowReject: false });
      await expect(decide(ctx, ctx.d1, id, 1, "p1", Verdict.REJECT)).to.be.revertedWithCustomError(ctx.gate, "OutOfScope");
      await expect(decide(ctx, ctx.d1, id, 1, "p1", 3)).to.be.revertedWithCustomError(ctx.gate, "InvalidVerdict");
    });

    it("nobody but the gate can approve on the escrow once the gate is the financial manager", async function () {
      const { ctx, id } = await pending();
      await expect(ctx.escrow.connect(ctx.d1).approve(id, 1, await hashOf(ctx.escrow, id, 1))).to.be.revertedWithCustomError(ctx.escrow, "NotFinancialManager");
      await expect(ctx.escrow.connect(ctx.admin).approve(id, 1, await hashOf(ctx.escrow, id, 1))).to.be.revertedWithCustomError(ctx.escrow, "NotFinancialManager");
    });

    it("re-entering decide from the escrow during execution is refused (state is written before the call)", async function () {
      const [admin, d1] = await ethers.getSigners();
      const audit = hash("p1");
      const mock = await (await ethers.getContractFactory("MockReentrantEscrow")).deploy(admin.address, audit);
      const gate = await (await ethers.getContractFactory("CoorReMandateGate")).deploy(await mock.getAddress(), MAX_VALIDITY);
      // The mock itself is registered as a delegate, so the only thing stopping the re-entry is the gate's own state.
      await gate.registerMandate(MANDATE, await terms(), [d1.address, await mock.getAddress()], [Kind.HUMAN, Kind.HUMAN], []);
      await mock.arm(await gate.getAddress(), MANDATE);
      await gate.connect(d1).decide(MANDATE, 0, 1, audit, Verdict.APPROVE, EVIDENCE);
      expect(await mock.approvals()).to.equal(1n);
      expect(await mock.reentryReverted()).to.equal(true);
    });
  });
  describe("reopening a below-threshold period", function () {
    const REASON = ethers.id("station offline");
    const reopen = (ctx, signer, id, period, label, reason = REASON) => ctx.gate.connect(signer).reopen(MANDATE, id, period, hash(label), reason, EVIDENCE);

    async function below(mode = Mode.HYBRID, quorum = 1) {
      const ctx = await loadFixture(fixture);
      const id = await ctx.escrow.agreementCount();
      await ctx.escrow.createAgreement(ctx.producer.address, ctx.funder.address, PERIOD_AMOUNT, THRESHOLD, mode, PERIODS);
      await ctx.escrow.connect(ctx.funder).deposit(id, { value: PERIOD_AMOUNT * 5n });
      await register(ctx, await terms({ quorum }), [ctx.d1, ctx.d2, ctx.agent], [Kind.HUMAN, Kind.HUMAN, Kind.AGENT]);
      await ctx.escrow.connect(ctx.oracle).submitBatch(id, 1, hash("low"), 10, 1);
      return { ctx, id };
    }

    it("a human delegate reopens it through the gate, in HYBRID and in AUTO, and the oracle may score again", async function () {
      for (const mode of [Mode.HYBRID, Mode.AUTO]) {
        const { ctx, id } = await below(mode);
        await expect(reopen(ctx, ctx.d1, id, 1, "low")).to.emit(ctx.gate, "ReopenDecided").and.to.emit(ctx.escrow, "PeriodReopened").withArgs(id, 1, await ctx.gate.getAddress(), hash("low"), REASON, 1);
        expect((await ctx.escrow.getPeriod(id, 1)).state).to.equal(State.Reopened);
        await ctx.escrow.connect(ctx.oracle).submitBatch(id, 1, hash("again"), 90, 1);
        expect((await ctx.escrow.getPeriod(id, 1)).state).to.equal(mode === Mode.AUTO ? State.Approved : State.PendingApproval);
      }
    });

    it("waits for the quorum, and the votes count only for the same reason", async function () {
      const { ctx, id } = await below(Mode.HYBRID, 2);
      await expect(reopen(ctx, ctx.d1, id, 1, "low")).to.emit(ctx.gate, "ReopenDecided");
      expect((await ctx.escrow.getPeriod(id, 1)).state).to.equal(State.BelowThreshold);
      await reopen(ctx, ctx.d2, id, 1, "low", ethers.id("another reason"));
      expect((await ctx.escrow.getPeriod(id, 1)).state).to.equal(State.BelowThreshold);
      await expect(reopen(ctx, ctx.d1, id, 1, "low")).to.be.revertedWithCustomError(ctx.gate, "AlreadyDecided");
      await expect(reopen(ctx, ctx.d3, id, 1, "low")).to.be.revertedWithCustomError(ctx.gate, "UnauthorizedActor"); // d3 is not a delegate
      expect((await ctx.escrow.getPeriod(id, 1)).state).to.equal(State.BelowThreshold);
    });

    it("is refused for agents, strangers, a wrong hash, an empty reason, a period that is not below threshold and a mandate without review power", async function () {
      const { ctx, id } = await below();
      await expect(reopen(ctx, ctx.agent, id, 1, "low")).to.be.revertedWithCustomError(ctx.gate, "UnauthorizedActor");
      await expect(reopen(ctx, ctx.stranger, id, 1, "low")).to.be.revertedWithCustomError(ctx.gate, "UnauthorizedActor");
      await expect(reopen(ctx, ctx.d1, id, 1, "other")).to.be.revertedWithCustomError(ctx.gate, "AuditHashMismatch");
      await expect(reopen(ctx, ctx.d1, id, 1, "low", ethers.ZeroHash)).to.be.revertedWithCustomError(ctx.gate, "InvalidReason");
      await ctx.escrow.connect(ctx.oracle).submitBatch(id, 2, hash("fine"), 90, 1);
      await expect(reopen(ctx, ctx.d1, id, 2, "fine")).to.be.revertedWithCustomError(ctx.gate, "PeriodNotBelowThreshold");

      const noReview = await loadFixture(fixture);
      await noReview.escrow.createAgreement(noReview.producer.address, noReview.funder.address, PERIOD_AMOUNT, THRESHOLD, Mode.HYBRID, PERIODS);
      await register(noReview, await terms({ allowReview: false }), [noReview.d1], [Kind.HUMAN]);
      await noReview.escrow.connect(noReview.oracle).submitBatch(0, 1, hash("low"), 10, 1);
      await expect(reopen(noReview, noReview.d1, 0, 1, "low")).to.be.revertedWithCustomError(noReview.gate, "OutOfScope");
    });

    it("never by the account that submitted the score", async function () {
      const ctx = await loadFixture(fixture);
      await ctx.escrow.createAgreement(ctx.producer.address, ctx.funder.address, PERIOD_AMOUNT, THRESHOLD, Mode.HYBRID, PERIODS);
      await register(ctx, await terms(), [ctx.d1], [Kind.HUMAN]);
      // a delegate that is also the submitter: authorize d1 as oracle in the oracle manager
      await ctx.oracleManager.authorizeOracle(ctx.d1.address);
      await ctx.escrow.connect(ctx.d1).submitBatch(0, 2, hash("low2"), 10, 1);
      await expect(reopen(ctx, ctx.d1, 0, 2, "low2")).to.be.revertedWithCustomError(ctx.gate, "SubmitterCannotDecide");
    });
  });
});
