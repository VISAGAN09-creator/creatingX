# Add a brand

1. Create the brand's Firebase project. Enable Authentication, Firestore, Storage, Hosting, and Cloud Functions on the Blaze plan.
2. Copy `brands/_template` to `brands/<id>/`. Add the brand's logo and favicon, then fill in every required value in `brand.json`, including the public Firebase web config and `basePath`.
3. Add `<id>` as an alias in `.firebaserc`, mapping it to the new project's real ID. Add the brand and its `FIREBASE_SA_<UPPERCASE_ID>` secret name to the matrix in `.github/workflows/deploy-brands.yml`.
4. Set Function secrets for that project: `RAZORPAY_KEY_SECRET` (the same value used by every brand), Gmail credentials, and `CORS_ALLOWED_ORIGINS`.
5. Create the `_config/collections` document in that project's Firestore.
6. Run `tools/set-admin-claim.cjs` for the admin user.
7. Add the domain to Razorpay and register that project's webhook URL and webhook secret.
8. Run `npm run deploy -- <id>`, add products in the admin panel, place a test order, and check the logo, email brand name, and Razorpay `notes.brand`.

Before a real deploy, review the selected project's alias and run `npm run deploy -- <id> --dry-run` to inspect the commands. The deploy script builds each brand separately and supplies its base-path API rewrite through a temporary Firebase config. It does not commit or retain that generated config.

For local deployments, install and authenticate the Firebase CLI first. The GitHub workflow authenticates with the per-brand service-account secret.
