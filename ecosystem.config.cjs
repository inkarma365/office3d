// pm2 process for Office3D on the server: `pm2 start ecosystem.config.cjs` (see docs/deploy.md).
module.exports = {
  apps: [{
    name: 'office3d',
    script: 'server/main.js',
    cwd: __dirname,
    node_args: '--disable-warning=ExperimentalWarning',   // node:sqlite still says it's experimental on Node 22
    env: { NODE_ENV: 'production' },
    max_memory_restart: '400M',
    time: true,
  }],
};
