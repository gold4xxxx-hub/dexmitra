# Supabase Deployment Guide

The secured-user and coin-trading features require database schema, private storage, and Edge Functions. Here's how to deploy:

## Step 1: Run Database Migration

1. Go to your [Supabase Dashboard](https://app.supabase.com)
2. Select your project: `dnfcnimefgokhezkzack`
3. Navigate to **SQL Editor** → Click **+ New Query**
4. Run `supabase/migrations/20261118230000_secured_users.sql`, then `20261120000000_2x_registration_details.sql`, `20261120010000_2x_dual_coin_holdings.sql`, `20261120020000_2x_coin_unit_pricing.sql`, `20261120030000_2x_per_coin_weight.sql`, `20261120040000_2x_investment_coin_holds.sql`, and `20261120050000_2x_coin_handovers.sql` in order
5. Confirm all migrations completed successfully

**What it creates:**
- `secured_users` table with an auto-generated serial number, user name, mobile, Aadhaar number and address, private front/back Aadhaar images, independent gold/silver coin details, and upline details
- `secured_user_investment_coin_holds` table for confirmed 2x investment holds
- `secured_user_coin_handovers` table for management authorizations and signed recipient confirmations
- `secured_user_nonces` table for one-time wallet-signature challenges
- RLS policies (direct table access denied for browsers; only Edge Function can read/write)
- `secured-user-ids` private storage bucket (10 MB max per file; PDF, JPG, PNG only)

## Step 2: Set Edge Function Environment Secrets

1. Go to **Project Settings** → **Functions** → **Environment Variables**
2. Add these secrets:
   - **SUPABASE_URL**: `https://dnfcnimefgokhezkzack.supabase.co`
   - **SUPABASE_SERVICE_ROLE_KEY**: Your service role key (from Project Settings > API > Service Role Key)
   - **SECURED_USERS_ADMIN_WALLET**: `0xA0fedfbfe186C90aB5a4CBb5Db1c704d72369746`
   - **SECURED_USERS_ALLOWED_ORIGINS**: `http://localhost:5173,https://dexmitra.com` (comma-separated)

## Step 3: Deploy the Edge Functions

### Option A: Using Supabase Dashboard (No CLI required)

Create and deploy both functions using their matching source files:

- `secured-users` from `supabase/functions/secured-users/index.ts`
- `coin-trading` from `supabase/functions/coin-trading/index.ts`

### Option B: Using Supabase CLI (If you install it later)

```bash
# Install Supabase CLI globally
npm install -g supabase

# Link your project
supabase link --project-ref dnfcnimefgokhezkzack

# Deploy both functions
supabase functions deploy secured-users
supabase functions deploy coin-trading
```

## Step 4: Verify the Function Works

After deployment, test with curl:

```bash
curl -X POST \
  -H "Content-Type: application/json" \
  -d '{"action":"challenge","wallet":"0xA0fedfbfe186C90aB5a4CBb5Db1c704d72369746","purpose":"list"}' \
  https://dnfcnimefgokhezkzack.supabase.co/functions/v1/secured-users
```

You should get a JSON response with a `nonce` and `message` for wallet signing.

## Step 5: Configure Your Local Environment

For local development, copy `.env.example` to `.env.local` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`.

For GitHub Pages, add those same names as repository variables/secrets under **Settings → Secrets and variables → Actions**, or as variables/secrets in the **`github-pages` Environment**. The build job uses that environment and passes the values to the production build; it fails if either is missing. Vite embeds `VITE_` variables in the browser bundle, so use only the Supabase publishable key here—never a service-role key.

## Step 6: Add Production URL to Allowed Origins

When you deploy to production, update the SECURED_USERS_ALLOWED_ORIGINS secret:

Go to **Project Settings** → **Functions** → **Environment Variables** → Edit `SECURED_USERS_ALLOWED_ORIGINS`:

```
http://localhost:5173,https://your-production-domain.com
```

## Troubleshooting

| Issue | Solution |
|-------|----------|
| "ID document storage upload failed" | Ensure `secured-user-ids` bucket exists and is private (not public) |
| "Wallet authorization expired" | Wallet challenge nonce is 5 min; re-request from the form |
| "Origin is not allowed" | Add your domain to `SECURED_USERS_ALLOWED_ORIGINS` |
| "Not authorized to view records" | Only the admin wallet (`0xA0fedfbfe186C90aB5a4CBb5Db1c704d72369746`) can view records |
| "Service is not configured" | Ensure all 4 environment secrets are set |

## Security Notes

- **Service Role Key**: Never expose this in frontend code or public repositories. It's only used server-side in the Edge Function.
- **Admin Wallet**: The 2x plan form will show the records page only when the connected wallet matches this admin wallet.
- **Private Storage**: ID documents are stored in a private bucket. Only the Edge Function can upload; only signed URLs (60-second expiry) allow viewing.
- **Wallet Signatures**: All form submissions and admin reads require Ethereum message signatures verified server-side.
- **30-day coin hold**: `secured-users` verifies confirmed investment transactions on BNB Smart Chain; `coin-trading` blocks app-based gold and silver buys and sells through 30 days after the investment block time.
- **Admin hold/unhold**: The contract owner's per-user controls write the contract's `blocked` status. This blocks contract actions, and the `coin-trading` Edge Function checks that same on-chain status before app-based coin buys and sells. Redeploy `coin-trading` when its source changes; no new migration is needed. If BNB Chain access status cannot be verified, trades are rejected.
- **Coin handover**: The configured admin/contract-owner wallet authorizes one combined handover of a user's registered coins. The user signs a confirmation with their recipient name; this does not remove any active trading hold.

---

Need help? Check the README.md for the full architecture.
