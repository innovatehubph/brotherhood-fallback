module.exports = {
  apps: [{
    name: 'brotherhood-fallback',
    script: 'fallback.js',
    cwd: '/srv/apps/brotherhood-fallback',
    instances: 1,
    exec_mode: 'fork',
    env: {
      NODE_ENV: 'production',
      FALLBACK_PORT: 5020,
      OLLAMA_URL: 'http://localhost:11434'
      // FALLBACK_BOT_TOKEN: 'add-token-here-if-you-want-telegram-bot'
    },
    max_memory_restart: '200M',
    error_file: '/root/.pm2/logs/brotherhood-fallback-error.log',
    out_file: '/root/.pm2/logs/brotherhood-fallback-out.log',
    time: true
  }]
};
