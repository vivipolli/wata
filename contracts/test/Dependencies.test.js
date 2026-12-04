// Production dependencies of this package are what its own code imports (audit 2026-11-20). Solana, Metaplex,
// Web3Auth, hedera-agent-kit, LangChain, react-router-dom, axios, tweetnacl and the Hedera SDK were declared
// without any import in contracts/, scripts/ or test/, and carried most of the audit's critical advisories.
const { expect } = require("chai");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));

function sources(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return sources(full);
    return /\.(js|ts)$/.test(e.name) ? [full] : [];
  });
}

describe("package dependencies", function () {
  const code = [path.join(ROOT, "hardhat.config.ts"), ...sources(path.join(ROOT, "scripts")), ...sources(path.join(ROOT, "test"))]
    .filter((f) => f !== __filename)
    .map((f) => fs.readFileSync(f, "utf8"))
    .join("\n");

  it("declares only production dependencies the code imports", function () {
    const unused = Object.keys(pkg.dependencies || {}).filter(
      (name) => !code.includes(`"${name}"`) && !code.includes(`'${name}'`)
    );
    expect(unused).to.deep.equal([]);
  });

  it("locks none of the removed packages", function () {
    const lock = fs.readFileSync(path.join(ROOT, "yarn.lock"), "utf8");
    for (const name of ["@solana/web3.js", "@metaplex-foundation/umi", "@web3auth/base", "hedera-agent-kit", "react-router-dom", "@langchain/core"]) {
      expect(lock.includes(`\n${name}@`) || lock.includes(`\n"${name}@`), name).to.equal(false);
    }
  });
});
