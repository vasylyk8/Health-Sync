// Sends a feature-news notification to people who ticked "Also tell me about new features" (checked at send time).
// Dry run by default: prints only the number of recipients.
//   PUSH_TITLE=... PUSH_BODY=... [PUSH_SEND=true] npx tsx scripts/push-news.ts
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { fcmSender, sendNews } from '../src/push/push.js';

const projectId = process.env.GCP_PROJECT_ID;
if (!projectId) throw new Error('GCP_PROJECT_ID is required.');
initializeApp({ projectId });
const send = process.env.PUSH_SEND === 'true';
const result = await sendNews(getFirestore(), await fcmSender(), { title: process.env.PUSH_TITLE ?? '', body: process.env.PUSH_BODY ?? '' }, { dryRun: !send });
console.log(JSON.stringify({ mode: send ? 'sent' : 'dry run', ...result }));
