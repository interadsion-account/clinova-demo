// pm2 start ecosystem.config.cjs   (the server reads .env itself)
module.exports = {
  apps: [{
    name: 'clinova-site',
    script: 'server.mjs',
    node_args: '--disable-warning=ExperimentalWarning',
    cwd: __dirname,
    max_memory_restart: '400M'
  }]
};
