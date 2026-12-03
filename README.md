# NKONNECT TECHNOLOGIES LTD app

Node.js + MongoDB + Paystack + VTpass (airtime and data). Admin page: /admin.html

## Render
- Build command: `npm install`
- Start command: `npm start`

## Environment variables (see .env.example)
MONGODB_URI, JWT_SECRET, PAYSTACK_SECRET_KEY, APP_URL, VTPASS_API_KEY, VTPASS_SECRET_KEY, VTPASS_BASE, DATA_MARKUP_PERCENT, ADMIN_USER, ADMIN_PASS

## Paystack webhook
https://YOUR-APP.onrender.com/api/paystack/webhook

## Changing the provider (Legitdataway or any other)
All provider code is in `provider.js`. Set `PROVIDER=custom` in Render, add `CUSTOM_BASE_URL` and `CUSTOM_TOKEN`,
then edit the parts marked `FILL IN` in the `custom` section using the provider's API docs.
Never put API keys or tokens in the code. Use Render environment variables.
