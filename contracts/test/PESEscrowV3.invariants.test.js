const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");

// Property test: random sequences of every public operation, from allowed and unauthorized callers,
// with the accounting invariants checked after each step. Seeds are fixed so a failure is reproducible.
const SEEDS = [1, 7, 42];
const STEPS = 120;
const PERIOD_AMOUNT = 100n;
const THRESHOLD = 70;
const WINDOW = 3600;
async function hashOf(escrow, a, p) {
  return (await escrow.getPeriod(a, p)).auditHash;
}
const FINAL = new Set([3n, 6n]); // Released, ClosedNoPay (BelowThreshold can be reopened by the manager)

function rng(seed) {
  let x = seed >>> 0;
  return () => {
    x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
    return x / 0x100000000;
  };
}

async function fixture() {
  const signers = await ethers.getSigners();
  const [admin, manager, oracle, producerA, funderA, funderB, attacker] = signers;
  const om = await (await ethers.getContractFactory("OracleManager")).deploy();
  await om.authorizeOracle(oracle.address);
  const escrow = await (await ethers.getContractFactory("PESEscrowV3")).deploy(await om.getAddress(), admin.address, manager.address, WINDOW, WINDOW);
  const refusing = await (await ethers.getContractFactory("MockProducer")).deploy(); // refuses HBAR
  return { escrow, admin, manager, oracle, producerA, funderA, funderB, attacker, refusing };
}

describe("PESEscrowV3 accounting properties (randomized)", function () {
  for (const seed of SEEDS) {
    it(`keeps every invariant over ${STEPS} random operations (seed ${seed})`, async function () {
      this.timeout(300000);
      const c = await loadFixture(fixture);
      const r = rng(seed);
      const pick = (arr) => arr[Math.floor(r() * arr.length)];
      const escrowAddress = await c.escrow.getAddress();
      const refusingAddress = await c.refusing.getAddress();

      // agreement 0: AUTO, producer A, funder A; agreement 1: HYBRID, refusing producer, funder B
      await c.escrow.createAgreement(c.producerA.address, c.funderA.address, PERIOD_AMOUNT, THRESHOLD, 0, 8);
      await c.escrow.createAgreement(refusingAddress, c.funderB.address, PERIOD_AMOUNT, THRESHOLD, 1, 8);
      const funders = [c.funderA.address, c.funderB.address];
      const owners = [c.producerA.address, refusingAddress, c.funderA.address, c.funderB.address];
      const finalSeen = new Map(); // "a:p" -> state once final
      const signerOf = { [c.funderA.address]: c.funderA, [c.funderB.address]: c.funderB, [c.attacker.address]: c.attacker };
      const PERIODS = 8;
      let hashCounter = 0;

      async function checkInvariants(label) {
        const liabilities = await c.escrow.totalLiabilities();
        expect(await ethers.provider.getBalance(escrowAddress), label).to.be.gte(liabilities);
        let sum = 0n;
        for (const id of [0, 1]) {
          const a = await c.escrow.getAgreement(id);
          const free = await c.escrow.freeBalance(id);
          expect(a.deposited, label).to.equal(a.released + a.refunded + a.committed + free);
          expect(a.funder, label).to.equal(funders[id]); // only the admin's setFunder before any deposit changes it
          expect(a.periodsOpened, label).to.be.lte(a.periodCount);
          sum += a.deposited - a.released - a.refunded;
        }
        for (const o of owners) sum += await c.escrow.pendingWithdrawals(o);
        expect(sum, label).to.equal(liabilities);
        for (const [key, state] of finalSeen) {
          const [a, p] = key.split(":").map(Number);
          expect((await c.escrow.getPeriod(a, p)).state, `${label} final ${key}`).to.equal(state);
        }
      }

      const ops = [
        async () => {
          const id = pick([0, 1]);
          // mostly the current funder, sometimes an outsider trying to fund (and take over) the agreement
          const who = r() < 0.75 ? signerOf[funders[id]] : pick([c.attacker, c.producerA, c.funderA, c.funderB]);
          await c.escrow.connect(who).deposit(id, { value: BigInt(1 + Math.floor(r() * 300)) });
        },
        async () => (await c.escrow.connect(pick([c.oracle, c.oracle, c.attacker])).submitBatch(pick([0, 1]), Math.floor(r() * PERIODS), ethers.id(`h${seed}-${hashCounter++}`), r() < 0.6 ? THRESHOLD + Math.floor(r() * 31) : Math.floor(r() * THRESHOLD), 1)),
        async () => {
          const q = Math.floor(r() * PERIODS);
          await c.escrow.connect(pick([c.manager, c.manager, c.attacker])).approve(1, q, await hashOf(c.escrow, 1, q));
        },
        async () => {
          const q = Math.floor(r() * PERIODS);
          await c.escrow.connect(pick([c.manager, c.attacker])).reject(1, q, await hashOf(c.escrow, 1, q));
        },
        async () => {
          const id = pick([0, 1]);
          const q = Math.floor(r() * PERIODS);
          await c.escrow.connect(pick([c.manager, c.manager, c.attacker])).reopen(id, q, await hashOf(c.escrow, id, q), ethers.id(`reason${hashCounter++}`));
        },
        async () => {
          // mostly a period that is really Approved (what a keeper would release), sometimes any period
          const approved = [];
          for (const id of [0, 1]) for (let q = 0; q < PERIODS; q++) if ((await c.escrow.getPeriod(id, q)).state === 2n) approved.push([id, q]);
          const [id, q] = approved.length > 0 && r() < 0.8 ? pick(approved) : [pick([0, 1]), Math.floor(r() * PERIODS)];
          await c.escrow.connect(pick([c.attacker, c.producerA])).release(id, q);
        },
        async () => (await c.escrow.connect(pick([c.admin, c.attacker])).refund(pick([0, 1]), BigInt(Math.floor(r() * 200)))),
        async () => (await c.escrow.connect(pick([c.admin, c.attacker])).closeNoPay(pick([0, 1]), Math.floor(r() * PERIODS))),
        async () => (await c.escrow.connect(pick([c.attacker, c.producerA])).expire(1, Math.floor(r() * PERIODS))),
        async () => (await c.refusing.pullPendingTo(escrowAddress, c.attacker.address)),
        async () => (await c.escrow.connect(pick([c.admin, c.attacker])).withdrawExcess(BigInt(Math.floor(r() * 5)))),
        async () => {
          const id = pick([0, 1]); const who = pick([c.admin, c.attacker]);
          const depositedBefore = (await c.escrow.getAgreement(id)).deposited;
          await c.escrow.connect(who).setFunder(id, c.attacker.address);
          // Reaching here means the call succeeded: only the admin, and only before any deposit.
          expect(who.address).to.equal(c.admin.address);
          expect(depositedBefore).to.equal(0n);
          funders[id] = c.attacker.address;
        },
        async () => { await time.increase(Math.floor(r() * WINDOW * 2)); },
      ];

      const ok = ops.map(() => 0);
      // both agreements start funded, as in the pilot
      await c.escrow.connect(c.funderA).deposit(0, { value: PERIOD_AMOUNT * 3n });
      await c.escrow.connect(c.funderB).deposit(1, { value: PERIOD_AMOUNT * 3n });
      for (let step = 0; step < STEPS; step++) {
        const i = Math.floor(r() * ops.length);
        try { await ops[i](); ok[i]++; } catch (e) {
          // Reverts are expected for unauthorized or invalid calls; anything else is a real failure.
          if (!/reverted/.test(String(e.message))) throw e;
        }
        for (const id of [0, 1]) for (let p = 0; p < PERIODS; p++) {
          const s = (await c.escrow.getPeriod(id, p)).state;
          if (FINAL.has(s) && !finalSeen.has(`${id}:${p}`)) finalSeen.set(`${id}:${p}`, s);
        }
        await checkInvariants(`seed ${seed} step ${step} op ${i}`);
      }
      // The sequence must really move money, not only collect reverts: deposit, submit and release succeeded.
      expect(ok[0], `seed ${seed} deposits`).to.be.greaterThan(0);
      expect(ok[1], `seed ${seed} submissions`).to.be.greaterThan(0);
      expect(ok[5], `seed ${seed} releases`).to.be.greaterThan(0);
    });
  }
});
