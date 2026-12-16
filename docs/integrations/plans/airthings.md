# Plan: Airthings

**Not built: blocked by Airthings' terms (16 Dec 2026).** Checked during the owner's overnight queue; per the owner's rule ("if a part is blocked by provider terms, leave a clear note and move on"), nothing was built.

## Why it is blocked
- The only route open to individual Airthings owners is the Consumer API: each person creates one API client (Client Credentials) in the Airthings dashboard. Airthings' Consumer API documentation describes it as "the limited read-only consumer version of the api, for personal use only".
- Airthings' Terms of Use (updated 7 Jul 2026): the Products and Services are "intended only to be used by Customers and Partners (if authorized by the Customer)", and "You agree not to allow any unauthorized third-party access to the Products or Services."
- KROK's design would have the user paste their Client ID and Secret into KROK so KROK's server reads their readings: that is third-party access by a service, not personal use.
- The other API (Airthings for Business integrations) is for paid business accounts and "solely for your internal business purposes": not a route for a consumer app either.

## What would unblock it
A written OK from Airthings that KROK may (a) read a consumer's readings with the API client the consumer creates and gives to KROK, and (b) pass those readings to the AI assistant the consumer connects. Or an Airthings partner programme with OAuth for third-party apps.

Draft question for the owner to send (Airthings support or partner contact; KROK's public contact is support@2ndopinions.ai):

> Hello Airthings team, KROK is an iPhone app that keeps a person's own health data in a private EU store so the AI assistant they choose (Claude, ChatGPT) can answer questions about it. Several users asked to include their indoor air readings (radon, CO2, VOC, PM, temperature, humidity) next to their sleep. Could we, with each user's explicit consent, read their readings through the Consumer API using the API client they create in their Airthings dashboard and share with KROK, and show those readings to the AI assistant the user connects? KROK would only read (never change settings), store the credentials encrypted, and delete everything when the user disconnects. If the Consumer API isn't meant for this, is there a partner route for third-party apps? Thank you.

## If Airthings says yes (outline for the build session)
Connect sheet with Client ID + Secret fields (the scope file's approved idea); token `POST accounts-api.airthings.com/v1/token` (client_credentials, `read:device:current_values`); `GET /v1/accounts`, `/devices`, `/devices/{sn}/samples` (hourly or daily resolution); polling every few hours; new `environment` data category with consent wording, stored per device/room in `ext.airthings.daily`, never mixed with Apple Health. Rate limit is per client per hour.
