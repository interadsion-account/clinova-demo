// Entry file for cPanel "Setup Node.js App" (Phusion Passenger loads CommonJS).
import('./server.mjs').catch((e) => { console.error(e); process.exit(1); });
