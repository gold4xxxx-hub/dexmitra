# Dexmitra contract dashboard

A React and Vite interface for reading and interacting with the contract at `0x47be6b78dC569764d474515e177109Ba67D3c123` on BNB Smart Chain.

## Run locally

```sh
npm install
npm run dev
```

The app reads contract state from the BNB Smart Chain public RPC. A browser wallet is required for transactions. The payment-token address must be entered in the dashboard and confirmed as allowed by the contract before token actions are enabled.

## Secured-user storage

The 2x registration form collects the user's name, mobile, address, Aadhaar number and both Aadhaar images, upline details, and separate quantity and weight-per-coin for each selected coin type. Users can select gold, silver, or both. Gold weights are 1, 2, 5, 10, 20, 50, or 100 g/coin at ₹18,000/g; silver weights are 40, 80, or 200 g/coin at ₹250/g. Total value is calculated as quantity × weight per coin × rate. The `secured-users` Supabase Edge Function stores the record and private Aadhaar images; serial numbers are generated automatically. The browser only uses the Supabase project URL and publishable key; never put a service-role key in the frontend or commit it to the repository. Only the configured contract-owner wallet can retrieve short-lived image links.

1. Copy `.env.example` to `.env.local` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`.
2. Install the pinned project dependencies, then link this project to Supabase and apply the migrations:

   ```sh
   npm install
   npm run supabase:login
   npm run supabase:link
   npm run supabase:push
   ```

   This includes `20261120000000_2x_registration_details.sql` for 2x user/Aadhaar details and the generated serial number, `20261120010000_2x_dual_coin_holdings.sql` for independent gold and silver holdings, `20261120020000_2x_coin_unit_pricing.sql` for per-gram unit prices and calculated totals, `20261120030000_2x_per_coin_weight.sql` for weight per coin, `20261120040000_2x_investment_coin_holds.sql` for 30-day holds after confirmed 2x investments, and `20261120050000_2x_coin_handovers.sql` for management authorization and recipient receipt confirmation.

3. Configure the Edge Function secrets with the current contract owner and exact website origins:

   ```sh
   supabase secrets set SECURED_USERS_ADMIN_WALLET=OWNER_WALLET SECURED_USERS_ALLOWED_ORIGINS=https://dexmitra.com,http://localhost:5173
   ```

4. Deploy both functions:

   ```sh
   npm run supabase:deploy
   ```

For local Supabase development, run `npm run supabase:start`. Use `npm run supabase:reset` to recreate the local database from the committed migrations, and `npm run supabase:stop` when finished. The local stack requires a running Docker-compatible container runtime.

For local Edge Function testing, copy `supabase/functions/.env.example` to `supabase/functions/.env` and fill it with local Supabase values. This file is ignored by Git; never expose or commit the service-role key.

The function verifies one-time wallet signatures for submissions and admin reads. The migration denies direct table access to browser roles and creates a private ID-document bucket. Registration for the 2x plan remains blocked until a secured-user record is successfully saved for the connected wallet. The contract itself does not enforce this requirement, so direct contract calls can bypass the dashboard gate.

After a confirmed investment by a 2x user, the app verifies the BNB Smart Chain transaction and stores an idempotent hold through 30 days after its block time. The `coin-trading` Edge Function checks this hold before either buying or selling gold or silver. Deploy both `secured-users` and `coin-trading`; this protects trading through the app and its Edge Function, not direct actions outside that system.

The contract owner can hold or unhold all users using the global contract pause control in Contract Administration. This pauses contract transactions for everyone; unpausing resumes actions for users who are not individually held. The owner can also hold or unhold individual users inline from the secured-users page. The contract's `blocked` status is the source of truth for individual holds: it blocks contract actions, and the `coin-trading` Edge Function checks the same status before app-based coin buys and sells. Redeploy `coin-trading` after updating its source. If BNB Chain access status cannot be verified, the function rejects the trade rather than allowing it through.

The dashboard only enables withdrawals on the first day of each month in UTC, in addition to the contract withdrawal cooldown. This is a frontend restriction: the Solidity source for the deployed contract is not in this repository, so direct calls to the current contract are not blocked by the monthly date rule. Enforcing the rule for all callers requires updating and deploying a contract that checks the UTC calendar date.

The contract owner can authorize one combined handover of a user's registered coins at any time from the secured-users page. The connected user then enters their recipient name and signs a wallet message to confirm receipt. This receipt does not cancel the separate 30-day trading hold.

## Verify and build

```sh
npm run lint
npm run build
```

## Deploy with GitHub Pages

Pushes to `main` run the workflow in `.github/workflows/pages.yml` and publish `dist/` to GitHub Pages. GitHub Actions variables/secrets or values in the `github-pages` Environment can override `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`; when unset, the workflow uses the corresponding public values from `.env.example`. The local `.env.local` file is ignored by Git and is not available to GitHub Actions. These `VITE_` values are included in the public browser bundle, so never use a service-role key.

The custom domain is `dexmitra.com`. In Hostinger hPanel, set the apex A records to GitHub Pages' published IPs (`185.199.108.153`, `185.199.109.153`, `185.199.110.153`, and `185.199.111.153`). Optionally point `www` to `gold4xxxx-hub.github.io` with a CNAME record. Remove conflicting A/AAAA records, then allow time for DNS propagation. GitHub Pages can issue HTTPS after DNS checks pass.

You can also run `npm run build` locally to verify the Pages artifact.

Audit status has not been independently verified. Contract actions can move funds and transactions are irreversible; verify the deployed address, token, and contract behavior before signing.
