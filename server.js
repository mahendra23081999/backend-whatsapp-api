import 'dotenv/config';
import { createServer } from 'http';
import { Server } from 'socket.io';
import app from './app.js';
import { connectDB } from './models/index.js';
import Setting from './models/setting.model.js';
import campaignScheduler from './utils/campaign-scheduler.js';
import automatedResponseWorker from './utils/automated-response-worker.js';
import { fixSettingsData } from './utils/fix-settings-data.js';
import { fixPlatformData } from './utils/fix-platform-data.js';
import { setContactImportSocketIo } from './queues/contact-import-queue.js';
// import './utils/system-settings.js';
import { getSequenceQueue } from './queues/sequence-queue.js';
import statusCronService from './cronjob/status.cronService.js';
import trialPeriodCronService from './cronjob/trialPeriod.cronService.js';
// import twitterPollCronService from './cronjob/twitter-poll.cronService.js'; // DISABLED: Twitter not working
import EmailTemplateService from './services/email-template.service.js';

async function loadStripeKeysFromSettings() {
  try {
    const setting = await Setting.findOne().select('stripe_secret_key stripe_publishable_key stripe_webhook_secret').lean();
    if (setting?.stripe_secret_key) {
      process.env.STRIPE_SECRET_KEY = setting.stripe_secret_key;
    }
    if (setting?.stripe_publishable_key) {
      process.env.STRIPE_PUBLISHABLE_KEY = setting.stripe_publishable_key;
    }
    if (setting?.stripe_webhook_secret) {
      process.env.STRIPE_WEBHOOK_SECRET = setting.stripe_webhook_secret;
    }
  } catch (err) {
    console.warn('Could not load Stripe keys from settings:', err.message);
  }
}

async function loadRazorpayKeysFromSettings() {
  try {
    const setting = await Setting.findOne().select('razorpay_key_id razorpay_key_secret razorpay_webhook_secret').lean();
    if (setting?.razorpay_key_id) {
      process.env.RAZORPAY_KEY_ID = setting.razorpay_key_id;
    }
    if (setting?.razorpay_key_secret) {
      process.env.RAZORPAY_KEY_SECRET = setting.razorpay_key_secret;
    }
    if (setting?.razorpay_webhook_secret) {
      process.env.RAZORPAY_WEBHOOK_SECRET = setting.razorpay_webhook_secret;
    }
  } catch (err) {
    console.warn('Could not load Razorpay keys from settings:', err.message);
  }
}

const PORT = process.env.PORT || 8080;

const httpServer = createServer(app);

const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map((o) => o.trim())
  : ['http://localhost:3000', 'http://localhost:5173'];

const io = new Server(httpServer, {
  cors: {
    origin: allowedOrigins,
    credentials: true,
  },
  path: '/socket.io',
  // Detect dead connections quickly so clients reconnect instead of silently missing messages
  pingInterval: 20000,
  pingTimeout: 20000,
  // Replay events (incoming WhatsApp / Facebook / Instagram / Telegram messages) that were
  // broadcast while a client was briefly disconnected, so the inbox stays in sync.
  connectionStateRecovery: {
    maxDisconnectionDuration: 2 * 60 * 1000,
    skipMiddlewares: true,
  },
});

app.set('io', io);
setContactImportSocketIo(io);

import('./services/whatsapp/unified-whatsapp.service.js').then(module => {
  module.default.setIO(io);
}).catch(err => console.error('Error setting IO in unifiedWhatsAppService:', err));

io.on('connection', (socket) => {
  console.log('WebSocket client connected:', socket.id);
  socket.on('disconnect', () => {
 
  });
});

(async () => {
  try {
    // .env is excluded from the Docker image (.dockerignore), so on Cloud Run these
    // must be set as service environment variables. Fail with a clear message instead
    // of crashing later with a vague error (which Cloud Run surfaces as instant 500s).
    const missing = ['JWT_SECRET'].filter((k) => !process.env[k]);
    if (!process.env.MONGO_URI && !process.env.MONGODB_URI) missing.push('MONGODB_URI');
    if (missing.length) {
      throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
    }

    await connectDB();
    await loadStripeKeysFromSettings();
    await loadRazorpayKeysFromSettings();
    await fixSettingsData();
    await fixPlatformData();
    await statusCronService();
    await trialPeriodCronService();
    // await twitterPollCronService(app); // DISABLED: Twitter not working
    await EmailTemplateService.init();


    import('./services/whatsapp/unified-whatsapp.service.js').then(module => {
      module.default.initializeAllConnections();
    }).catch(err => console.error('Error importing unifiedWhatsAppService for initialization:', err));

    httpServer.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on port ${PORT}`);
  console.log('WebSocket (Socket.IO) enabled at path /socket.io');

  campaignScheduler.start();
  console.log('Campaign scheduler started');

  automatedResponseWorker.start();
  console.log('Automated response worker started');

  setInterval(async () => {
    try {
      const { default: appointmentService } =
        await import('./services/appointment.service.js');

      await appointmentService.processPendingReminders();
    } catch (err) {
      console.error('[ReminderInterval] Error:', err.message);
    }
  }, 60 * 60 * 1000);

  console.log('Appointment reminder service started (1h interval)');

  getSequenceQueue().catch(err =>
    console.error('Error starting sequence queue worker', err)
  );
});

    //   httpServer.listen(PORT, '0.0.0.0', () => {
    //   console.log(`Server running at http://localhost:${PORT}`);
    //   console.log('WebSocket (Socket.IO) enabled at path /socket.io');

    //   campaignScheduler.start();
    //   console.log('Campaign scheduler started');

    //   automatedResponseWorker.start();
    //   console.log('Automated response worker started');

    //   setInterval(async () => {
    //     try {
    //       const { default: appointmentService } = await import('./services/appointment.service.js');
    //       await appointmentService.processPendingReminders();
    //     } catch (err) {
    //       console.error('[ReminderInterval] Error:', err.message);
    //     }
    //   }, 60 * 60 * 1000);
    //   console.log('Appointment reminder service started (1h interval)');

    //   getSequenceQueue().catch(err => console.error('Error starting sequence queue worker', err));
    // });
  } catch (err) {
    console.error('Error starting server:', err);
    process.exit(1);
  }
})();
