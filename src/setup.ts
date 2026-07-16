import { CONFIG } from "./config";
import { oauthManager } from "./auth";

async function main() {
  const requested = process.argv[2];
  const accounts = requested ? [requested] : CONFIG.accounts.map((a) => a.name);

  for (const accountKey of accounts) {
    console.log(`\n=== Autenticando cuenta: ${accountKey} ===`);
    await oauthManager.setupNewAccount(accountKey);
  }

  console.log("\nTodas las cuentas fueron autenticadas.");
}

main().catch((err) => {
  console.error("Setup falló:", err);
  process.exit(1);
});
