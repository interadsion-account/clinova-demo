// pm2 start ecosystem.config.cjs   (reads .env via node --env-file)
module.exports = {
  apps: [{
    name: 'clinova-mcp',
    script: 'server.mjs',
    node_args: '--env-file=.env',
    cwd: __dirname,
    max_memory_restart: '300M'
  }]
};
