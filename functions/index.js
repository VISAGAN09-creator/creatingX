// ============================================================================
// FIREBASE CLOUD FUNCTIONS ENTRY POINT
// ============================================================================
// Exports the Express app from server.cjs as a Firebase HTTPS Cloud Function.
// Firebase Hosting rewrites /api/** requests to this function.
//
// The predeploy script copies server.cjs and gateway/ into this directory
// so they are available in the Cloud Functions runtime.
// ============================================================================

const functions = require('firebase-functions');
const { app, reconcileRazorpayOrders } = require('./server.cjs');

exports.api = functions
  .runWith({
    secrets: [
      'GMAIL_USER',
      'GMAIL_APP_PASSWORD',
      'CUSTOMER_OTP_SECRET',
      'RAZORPAY_KEY_ID',
      'RAZORPAY_KEY_SECRET',
      'RAZORPAY_WEBHOOK_SECRET',
    ],
  })
  .https.onRequest(app);

exports.reconcileRazorpayOrders = functions
  .runWith({
    maxInstances: 1,
    timeoutSeconds: 300,
    secrets: ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'GMAIL_USER', 'GMAIL_APP_PASSWORD'],
  })
  .pubsub.schedule('every 15 minutes')
  .onRun(() => reconcileRazorpayOrders());
