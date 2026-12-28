<p align="center">
  <img src="docs/readme/hero.svg" width="100%" alt="W.A.T.A. Payment for water ecosystem services, with public proof on Hedera. 5th place in the DLT for Operations track of the Hedera Africa Hackathon 2025, the only Brazilian project among the winners.">
</p>

<p align="center">
  <a href="#recognition"><img src="docs/readme/badge-award.svg" height="30" alt="5th place, Hedera Africa Hackathon 2025"></a>
  <a href="#live-on-hedera-testnet"><img src="docs/readme/badge-testnet.svg" height="30" alt="Live on Hedera testnet"></a>
  <a href="#live-on-hedera-testnet"><img src="docs/readme/badge-sourcify.svg" height="30" alt="3 contracts verified on Sourcify, exact match"></a>
  <a href="#built-to-be-trusted"><img src="docs/readme/badge-tests.svg" height="30" alt="2,031 automated tests, all passing"></a>
</p>

<h3 align="center">Paying for clean water, with proof anyone can check.</h3>

<p align="center">
  <a href="https://catitodev.github.io/wata-demosite/"><b>Website</b></a> &nbsp;·&nbsp;
  <a href="https://catitodev.github.io/wata-demosite/app/"><b>Try the demo app</b></a> &nbsp;·&nbsp;
  <a href="#the-film"><b>Watch the film</b></a> &nbsp;·&nbsp;
  <a href="#live-on-hedera-testnet"><b>Contracts on HashScan</b></a>
</p>

---

Rural producers who protect springs and riverbanks deliver cleaner water to everyone downstream. Payment for ecosystem services (PES) rewards that work, but today the proof is slow paperwork and the payment depends on trust.

**W.A.T.A. (Water Accountability and Transaction Automation)** turns that into a verifiable cycle. Public water-quality data are scored period by period, the funder's money waits in a smart contract on Hedera, and the producer is paid when the water meets the agreed standard. Every step leaves a public record that a funder, a basin committee or an auditor can check for themselves, without asking anyone.

## Recognition

<p align="center">
  <img src="docs/readme/award-numbers.svg" width="100%" alt="5th place in the DLT for Operations track; the only Brazilian project among the winners; 13,000+ developers; 1,300+ projects submitted">
</p>

W.A.T.A. was awarded **5th place in the DLT for Operations track of the Hedera Africa Hackathon 2025**, and it is **the only Brazilian project among the winners**. The organisers announced the edition as the largest Web3 hackathon in the world, with more than 13,000 developers and more than 1,300 projects submitted. The award brought W.A.T.A. into the Hedera Africa Hackathon Incubation Program.

<sub>Source: <a href="https://africa.com/whats-happening/2025-hedera-africa-hackathon-announces-winners-officially-becomes-the-largest-web3-hackathon-globally">2025 Hedera Africa Hackathon announces winners</a>, Africa.com, 30 April 2026.</sub>

## The film

<p align="center">
  <a href="https://github.com/user-attachments/assets/bce6b7b5-d7b0-4017-a23b-e4e1593c499f"><img src="docs/readme/film-poster.jpg" width="100%" alt="Watch the W.A.T.A. film, 56 seconds"></a>
</p>

<p align="center"><sub>From a river with no proof to a payment with a public record, in under a minute. The app screens show illustrative data.</sub></p>

<p align="center">
  <a href="https://catitodev.github.io/wata-demosite/app/"><img src="docs/readme/button-demo.svg" height="44" alt="Try the demo app"></a>
  &nbsp;
  <a href="https://catitodev.github.io/wata-demosite/"><img src="docs/readme/button-website.svg" height="44" alt="Visit the website"></a>
</p>

## How it works

<table>
  <tr>
    <td align="center" width="20%"><img src="docs/readme/step-measure.svg" width="80" alt=""><br><b>Measure</b></td>
    <td align="center" width="20%"><img src="docs/readme/step-score.svg" width="80" alt=""><br><b>Score</b></td>
    <td align="center" width="20%"><img src="docs/readme/step-escrow.svg" width="80" alt=""><br><b>Escrow</b></td>
    <td align="center" width="20%"><img src="docs/readme/step-decide.svg" width="80" alt=""><br><b>Decide</b></td>
    <td align="center" width="20%"><img src="docs/readme/step-pay.svg" width="80" alt=""><br><b>Pay and record</b></td>
  </tr>
  <tr>
    <td valign="top"><sub>Public monitoring data from INEA, the Rio de Janeiro state environment institute, imported station by station. Every row is imported or reported with its reason.</sub></td>
    <td valign="top"><sub>Each period is scored against the CONAMA 357 class 2 limits, with parameter weights from INEA's water-quality index.</sub></td>
    <td valign="top"><sub>The funder deposits into <code>PESEscrowV3</code>. Only the funder fixed for the agreement can deposit, and a score below the threshold is never paid.</sub></td>
    <td valign="top"><sub>In governed agreements a manager decides under a registered <b>CoorRe</b> mandate, and the backend checks that the on-chain event matches the signed decision. A period below the threshold can be reopened for a new score at most twice, with a written reason whose hash goes on-chain.</sub></td>
    <td valign="top"><sub>Approved periods are paid to the producer. Audit records go to a Hedera Consensus Service topic, and each paid period can be certified as an NFT.</sub></td>
  </tr>
</table>

Contract reads go through the Hedera Mirror Node, with no fee and no key. Only signed writes use the Hedera SDK.

**CoorRe** is the governance layer behind the Decide step: a mandate names who may decide, on which agreements and within which limits, and every decision is checked against it before any money moves. CoorRe is by Clarkson Bartalini and Ramon Porto, under Apache-2.0 (see [`contracts/contracts/COORRE_NOTICE.md`](contracts/contracts/COORRE_NOTICE.md)).

## Live on Hedera testnet

The current contracts were deployed on **20 November 2026**, after an audit and a full rehearsal on a local Hedera network. Their source is published and verified on Sourcify with an exact match, so anyone can confirm that the code on the ledger is the code in this repository.

| Contract | Role | Hedera ID | Verified source |
|---|---|---|---|
| `PESEscrowV3` v3.2 | Holds the deposit and releases each approved period | [0.0.11546447](https://hashscan.io/testnet/contract/0.0.11546447) | [Sourcify](https://repo.sourcify.dev/296/0x0000000000000000000000000000000000b02f4f) |
| `CoorReMandateGate` | Financial manager: decisions under a CoorRe mandate | [0.0.11546465](https://hashscan.io/testnet/contract/0.0.11546465) | [Sourcify](https://repo.sourcify.dev/296/0x0000000000000000000000000000000000b02f61) |
| `OracleManager` | Authorises the oracle that submits the scores | [0.0.11546416](https://hashscan.io/testnet/contract/0.0.11546416) | [Sourcify](https://repo.sourcify.dev/296/0x0000000000000000000000000000000000b02f30) |

Administration uses a 2-of-3 threshold key. The full deployment record, with every transaction id and its fee, is in [`contracts/deployments/hedera-testnet-escrow-v3-2.json`](contracts/deployments/hedera-testnet-escrow-v3-2.json).

**Already proven.** In October 2026, a pilot on the previous escrow ran 4 agreements on public INEA data from 4 monitoring stations: 18 payments were released (36 HBAR), and 1 period was refused because its score of 63 was below the threshold. That escrow was then closed on the ledger, and the unused 6 HBAR went back to the funder.

**Next.** The institutional pilot on v3.2, with the three roles (producer, funder and manager), at least 30 transactions over at least 2 payment cycles, and the first 10 NFT certificates.

> Everything here runs on the Hedera **testnet**. No real money moves.

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/hedera-logo-white.svg">
    <img src="docs/readme/hedera-logo-black.svg" height="28" alt="Hedera">
  </picture>
  <br>
  <sub>Built on Hedera. W.A.T.A. is not affiliated with, sponsored by, or endorsed by Hedera Hashgraph, LLC.</sub>
</p>

## Try it

- **[Website](https://catitodev.github.io/wata-demosite/)**: the project in a few minutes.
- **[Demo app](https://catitodev.github.io/wata-demosite/app/)**: the real interface for producers, funders and managers, running in your browser with illustrative data and a simulated wallet. Nothing is sent anywhere.
- **[Hackathon pitch](https://youtu.be/GiOs8k2sy3E)**: the original submission video.

## Built to be trusted

Money and public proof leave no room for shortcuts, so the code is held to that standard.

- **2,031 automated tests, all passing:** 1,226 in the backend (access control, safety and database), 675 in the interface and 130 on the contracts, including randomized accounting invariants.
- **Pull payments and re-entrancy guards** in the escrow: a producer whose account refuses HBAR can pull the payment to another account of their choice, and nobody else, the admin included, can move it.
- **Code guards** in [`tools/guards`](tools/guards) stop patterns that must never return, such as a secret, a local path or an internal note in a tracked file.
- **No keys in the repository.** Configuration comes from environment variables, and the deployment records hold ids and hashes only.

## Repository

| Path | Contents |
|---|---|
| `contracts/` | Solidity 0.8.28 with Hardhat: `PESEscrowV3`, `OracleManager`, `CoorReMandateGate` and their tests |
| `backend/` | Express and Prisma (SQLite): authentication, wallet linking by signed challenge, scoring, escrow, decisions, certificates, deploy and pilot scripts |
| `frontend/` | React 19, Vite and wagmi (Hedera testnet, chain id 296): producer, funder and manager screens, agreements and certificates, in Portuguese and English, light and dark themes |
| `contracts/deployments/` | Public records of deployments and rehearsals (ids and hashes only, never keys) |
| `tools/guards/` | Code guards run on every tracked file |

## Running locally

```bash
cd backend && yarn install --frozen-lockfile
npx tsc --noEmit
yarn test:security        # access control and safety suite, no database
yarn test                 # full suite on a throwaway SQLite database

cd ../contracts && npx hardhat test

cd ../frontend && yarn install --frozen-lockfile
yarn test && npx tsc --noEmit && yarn build

cd .. && node tools/guards/check.mjs
```

Configuration comes from environment variables (see `backend/.env.example`). Secrets are never committed. The backend listens on `127.0.0.1` unless `HOST` is set, and `start` applies the Prisma migrations to the database given by `DATABASE_URL`.

## Incubation

W.A.T.A. is part of The Hashgraph Incubation Program, which supports winners of the Hedera Africa Hackathon through incubation to seed-readiness, from October 2026 to January 2027. The program is run by Dar Blockchain with The Hashgraph Association, Wiki Startup and UGFS North Africa.

<sub>Source: <a href="https://www.hashgraph.swiss/news-all/dar-blockchain-and-the-hashgraph-association-launch-web3-incubation-program">Dar Blockchain and The Hashgraph Association Launch Web3 Incubation Program</a>, The Hashgraph Association, 21 October 2026.</sub>

## Team

- **Vivian Polli** ([@vivipolli](https://github.com/vivipolli)), Lead Developer who co-started W.A.T.A., developer and Hedera Africa Hackathon 2025 winner.
- **Ramon Porto**, Project Coordinator & Co-founder. Environmental manager, master's student in water resources management and regulation.
- **Clarkson Bartalini** ([@catitodev](https://github.com/catitodev)), Lead Developer for the continuity and RWA application of the project & Co-founder.

Contact: [contato@datzit.com.br](mailto:contato@datzit.com.br)

---

<p align="center"><sub>© 2026 W.A.T.A. Tecnologia e Impacto Inova Simples (I.S.)</sub></p>
