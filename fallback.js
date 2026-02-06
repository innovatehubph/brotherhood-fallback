/**
 * Brotherhood Fallback System v3 - OpenRouter Edition
 *
 * Kapag nag-expire ang Anthropic subscription o down si Claude/Clawdbot,
 * ito ang mag-take over gamit ang OpenRouter with cheap/free models.
 *
 * Models (priority order):
 * 1. DeepSeek Chat - Super cheap, very capable
 * 2. Qwen 2.5 72B - Free tier available
 * 3. Llama 3.3 70B - Free tier available
 * 4. Gemini Flash - Free tier available
 *
 * Modes:
 * 1. HTTP API (always on) - localhost:5020
 * 2. Telegram Bot (optional) - needs separate token
 */

import { Telegraf } from 'telegraf';
import { exec } from 'child_process';
import { promisify } from 'util';
import http from 'http';

const execAsync = promisify(exec);

// ============================================================================
// Configuration
// ============================================================================

const CONFIG = {
    http: {
        port: process.env.FALLBACK_PORT || 5020
    },
    telegram: {
        token: process.env.FALLBACK_BOT_TOKEN || null,
        enabled: !!process.env.FALLBACK_BOT_TOKEN
    },
    openrouter: {
        apiKey: process.env.OPENROUTER_API_KEY || '',
        baseUrl: 'https://openrouter.ai/api/v1',
        // Models ordered by cost-effectiveness (cheapest/free first)
        models: [
            'deepseek/deepseek-chat',           // $0.14/M input, $0.28/M output - BEST VALUE
            'qwen/qwen-2.5-72b-instruct',       // Free tier available
            'meta-llama/llama-3.3-70b-instruct', // Free tier available
            'google/gemini-2.0-flash-001',      // Very cheap
            'mistralai/mistral-small-24b-instruct-2501', // Cheap
        ],
        timeout: 60000,
        maxTokens: 4096
    },
    bossMarc: {
        telegramId: 1104423387
    }
};

// ============================================================================
// OpenRouter Client
// ============================================================================

class OpenRouterClient {
    constructor() {
        this.apiKey = CONFIG.openrouter.apiKey;
        this.baseUrl = CONFIG.openrouter.baseUrl;
        this.currentModel = CONFIG.openrouter.models[0];
        this.failedModels = new Set();
    }

    async chat(message, options = {}) {
        const { systemPrompt, model, temperature = 0.7 } = options;
        const useModel = model || this.currentModel;

        const messages = [];
        if (systemPrompt) {
            messages.push({ role: 'system', content: systemPrompt });
        }
        messages.push({ role: 'user', content: message });

        try {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), CONFIG.openrouter.timeout);

            const res = await fetch(`${this.baseUrl}/chat/completions`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${this.apiKey}`,
                    'HTTP-Referer': 'https://innovatehub.ph',
                    'X-Title': 'Brotherhood Fallback'
                },
                body: JSON.stringify({
                    model: useModel,
                    messages,
                    temperature,
                    max_tokens: CONFIG.openrouter.maxTokens,
                    stream: false
                }),
                signal: controller.signal
            });

            clearTimeout(timeout);

            if (!res.ok) {
                const errorData = await res.json().catch(() => ({}));
                throw new Error(errorData.error?.message || `HTTP ${res.status}`);
            }

            const data = await res.json();
            const response = data.choices?.[0]?.message?.content || 'No response';

            // Reset failed models on success
            this.failedModels.delete(useModel);

            return {
                success: true,
                response: response.trim(),
                model: useModel,
                usage: data.usage || {},
                cost: this.estimateCost(data.usage, useModel)
            };
        } catch (error) {
            console.error(`[OpenRouter] Error with ${useModel}:`, error.message);
            this.failedModels.add(useModel);

            // Try next model in priority list
            const currentIdx = CONFIG.openrouter.models.indexOf(useModel);
            for (let i = currentIdx + 1; i < CONFIG.openrouter.models.length; i++) {
                const nextModel = CONFIG.openrouter.models[i];
                if (!this.failedModels.has(nextModel)) {
                    console.log(`[OpenRouter] Falling back to: ${nextModel}`);
                    this.currentModel = nextModel;
                    return this.chat(message, { ...options, model: nextModel });
                }
            }

            return {
                success: false,
                error: error.message,
                model: useModel
            };
        }
    }

    estimateCost(usage, model) {
        if (!usage) return null;
        
        // Approximate costs per 1M tokens (as of 2026)
        const costs = {
            'deepseek/deepseek-chat': { input: 0.14, output: 0.28 },
            'qwen/qwen-2.5-72b-instruct': { input: 0, output: 0 }, // Free
            'meta-llama/llama-3.3-70b-instruct': { input: 0, output: 0 }, // Free
            'google/gemini-2.0-flash-001': { input: 0.1, output: 0.4 },
            'mistralai/mistral-small-24b-instruct-2501': { input: 0.1, output: 0.3 }
        };

        const modelCost = costs[model] || { input: 0.5, output: 1.5 };
        const inputCost = (usage.prompt_tokens || 0) * modelCost.input / 1000000;
        const outputCost = (usage.completion_tokens || 0) * modelCost.output / 1000000;

        return {
            input: inputCost,
            output: outputCost,
            total: inputCost + outputCost,
            formatted: `$${(inputCost + outputCost).toFixed(6)}`
        };
    }

    async isAvailable() {
        try {
            const res = await fetch(`${this.baseUrl}/models`, {
                headers: { 'Authorization': `Bearer ${this.apiKey}` },
                signal: AbortSignal.timeout(5000)
            });
            return res.ok;
        } catch {
            return false;
        }
    }

    async getModels() {
        try {
            const res = await fetch(`${this.baseUrl}/models`, {
                headers: { 'Authorization': `Bearer ${this.apiKey}` }
            });
            const data = await res.json();
            
            // Filter to our preferred models
            return CONFIG.openrouter.models.map(id => {
                const model = data.data?.find(m => m.id === id);
                return {
                    id,
                    name: model?.name || id.split('/')[1],
                    available: !!model,
                    pricing: model?.pricing || null
                };
            });
        } catch {
            return CONFIG.openrouter.models.map(id => ({ id, name: id, available: false }));
        }
    }

    selectModel(modelId) {
        if (CONFIG.openrouter.models.includes(modelId)) {
            this.currentModel = modelId;
            return true;
        }
        return false;
    }

    resetFailedModels() {
        this.failedModels.clear();
        this.currentModel = CONFIG.openrouter.models[0];
    }
}

const openrouter = new OpenRouterClient();

// ============================================================================
// System Prompts
// ============================================================================

const SYSTEM_PROMPTS = {
    general: `Ikaw si Bantay, ang Brotherhood AI Assistant. Filipino ka at tumutulong kay Boss Marc.
Maikli at direct ang sagot mo. Kung hindi mo alam, sabihin mo.
Ikaw ang fallback AI kapag offline si Claude at Clawdbot.
You are powered by OpenRouter using DeepSeek/Qwen models.`,

    coding: `You are a helpful coding assistant. Be concise and provide working code.
- Write clean, production-ready code
- Include brief explanations
- Mention important caveats and edge cases
Powered by OpenRouter (Brotherhood Fallback).`,

    server: `You are a Linux server admin assistant. Be direct and provide working commands.
Focus on: PM2, Docker, systemd, nginx, security, monitoring.
Always explain what commands do before running them.`,

    tagalog: `Ikaw si Bantay. Sumagot ka sa Tagalog/Filipino.
Maging friendly at helpful. Maikli lang ang sagot pero complete.
Huwag mag-English kung hindi kailangan.`
};

// ============================================================================
// HTTP Server (Always On)
// ============================================================================

const server = http.createServer(async (req, res) => {
    // CORS headers
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Auth-Key');
    res.setHeader('Content-Type', 'application/json');

    if (req.method === 'OPTIONS') {
        res.writeHead(200);
        return res.end();
    }

    const url = new URL(req.url, `http://${req.headers.host}`);
    const path = url.pathname;

    // Health check
    if (path === '/health' || path === '/') {
        const openrouterOk = await openrouter.isAvailable();
        return res.end(JSON.stringify({
            status: 'ok',
            service: 'brotherhood-fallback',
            version: '3.0.0',
            provider: 'openrouter',
            openrouter: openrouterOk ? 'online' : 'offline',
            model: openrouter.currentModel,
            timestamp: new Date().toISOString()
        }));
    }

    // List models
    if (path === '/models') {
        const models = await openrouter.getModels();
        return res.end(JSON.stringify({ 
            models, 
            current: openrouter.currentModel,
            failedModels: Array.from(openrouter.failedModels)
        }));
    }

    // Select model
    if (path === '/model' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', () => {
            try {
                const { model } = JSON.parse(body);
                if (openrouter.selectModel(model)) {
                    res.end(JSON.stringify({ success: true, model }));
                } else {
                    res.writeHead(400);
                    res.end(JSON.stringify({ error: 'Invalid model' }));
                }
            } catch (error) {
                res.writeHead(400);
                res.end(JSON.stringify({ error: error.message }));
            }
        });
        return;
    }

    // Reset failed models
    if (path === '/reset' && req.method === 'POST') {
        openrouter.resetFailedModels();
        return res.end(JSON.stringify({ 
            success: true, 
            model: openrouter.currentModel 
        }));
    }

    // Chat endpoint
    if (path === '/chat' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', async () => {
            try {
                const { message, mode, model, temperature } = JSON.parse(body);

                if (!message) {
                    res.writeHead(400);
                    return res.end(JSON.stringify({ error: 'Message required' }));
                }

                const systemPrompt = SYSTEM_PROMPTS[mode] || SYSTEM_PROMPTS.general;
                const result = await openrouter.chat(message, { systemPrompt, model, temperature });

                res.end(JSON.stringify(result));
            } catch (error) {
                res.writeHead(500);
                res.end(JSON.stringify({ error: error.message }));
            }
        });
        return;
    }

    // Server status (PM2)
    if (path === '/server/status') {
        try {
            const { stdout } = await execAsync('pm2 jlist');
            const processes = JSON.parse(stdout);

            const services = processes.map(p => ({
                name: p.name,
                status: p.pm2_env.status,
                uptime: p.pm2_env.pm_uptime ? Date.now() - p.pm2_env.pm_uptime : 0,
                memory: p.monit?.memory || 0,
                cpu: p.monit?.cpu || 0
            }));

            res.end(JSON.stringify({ services }));
        } catch (error) {
            res.writeHead(500);
            res.end(JSON.stringify({ error: error.message }));
        }
        return;
    }

    // System health
    if (path === '/server/health') {
        try {
            const [memory, disk, load] = await Promise.all([
                execAsync('free -m | grep Mem').then(r => {
                    const parts = r.stdout.trim().split(/\s+/);
                    return { total: +parts[1], used: +parts[2], free: +parts[3] };
                }).catch(() => null),
                execAsync('df -h / | tail -1').then(r => {
                    const parts = r.stdout.trim().split(/\s+/);
                    return { size: parts[1], used: parts[2], available: parts[3], percent: parts[4] };
                }).catch(() => null),
                execAsync('cat /proc/loadavg').then(r => {
                    const parts = r.stdout.trim().split(' ');
                    return { load1: +parts[0], load5: +parts[1], load15: +parts[2] };
                }).catch(() => null)
            ]);

            res.end(JSON.stringify({ memory, disk, load }));
        } catch (error) {
            res.writeHead(500);
            res.end(JSON.stringify({ error: error.message }));
        }
        return;
    }

    // Docker status
    if (path === '/server/docker') {
        try {
            const { stdout } = await execAsync('docker ps --format "{{.Names}}\t{{.Status}}\t{{.Image}}"');
            const containers = stdout.trim().split('\n').filter(Boolean).map(line => {
                const [name, status, image] = line.split('\t');
                return { name, status, image };
            });
            res.end(JSON.stringify({ containers }));
        } catch (error) {
            res.writeHead(500);
            res.end(JSON.stringify({ error: error.message }));
        }
        return;
    }

    // Restart service (POST only, needs auth)
    if (path.startsWith('/server/restart/') && req.method === 'POST') {
        const authKey = req.headers['x-auth-key'];
        if (authKey !== 'brotherhood-2026') {
            res.writeHead(401);
            return res.end(JSON.stringify({ error: 'Unauthorized' }));
        }

        const service = path.split('/').pop();
        try {
            await execAsync(`pm2 restart ${service}`);
            res.end(JSON.stringify({ success: true, service, action: 'restarted' }));
        } catch (error) {
            res.writeHead(500);
            res.end(JSON.stringify({ error: error.message }));
        }
        return;
    }

    // 404
    res.writeHead(404);
    res.end(JSON.stringify({ error: 'Not found', availableEndpoints: [
        'GET  /', 'GET  /health', 'GET  /models', 
        'POST /model', 'POST /chat', 'POST /reset',
        'GET  /server/status', 'GET  /server/health', 'GET  /server/docker'
    ]}));
});

// ============================================================================
// Telegram Bot (Optional)
// ============================================================================

let bot = null;

if (CONFIG.telegram.enabled) {
    bot = new Telegraf(CONFIG.telegram.token);

    const isAuthorized = (ctx) => ctx.from?.id === CONFIG.bossMarc.telegramId;
    const userModes = new Map();

    bot.start(async (ctx) => {
        if (!isAuthorized(ctx)) {
            return ctx.reply('Hindi ka authorized.');
        }

        const openrouterStatus = await openrouter.isAvailable();

        ctx.replyWithMarkdown(`
🛡️ *Brotherhood Fallback v3*
_Powered by OpenRouter_

Kumusta Boss! Ako si Bantay.

• OpenRouter: ${openrouterStatus ? '✅' : '❌'}
• Model: \`${openrouter.currentModel}\`

*Available Models:*
• DeepSeek Chat ($0.14/M) - Best value
• Qwen 2.5 72B - Free
• Llama 3.3 70B - Free
• Gemini Flash - Very cheap

*Commands:*
/ask - Tanong sa AI
/code - Coding mode
/model - Change model
/status - Service status
/health - System health
/docker - Docker containers
`);
    });

    bot.command('ask', (ctx) => {
        if (!isAuthorized(ctx)) return;
        userModes.set(ctx.from.id, 'general');
        ctx.reply('🤖 Send your question:');
    });

    bot.command('code', (ctx) => {
        if (!isAuthorized(ctx)) return;
        userModes.set(ctx.from.id, 'coding');
        ctx.reply('💻 Coding mode activated. Send your question:');
    });

    bot.command('model', async (ctx) => {
        if (!isAuthorized(ctx)) return;
        const models = await openrouter.getModels();
        let msg = '🧠 *Available Models*\n\n';
        models.forEach((m, i) => {
            const isCurrent = m.id === openrouter.currentModel;
            msg += `${isCurrent ? '✅' : '⚪'} \`/setmodel ${i}\` - ${m.name}\n`;
        });
        ctx.replyWithMarkdown(msg);
    });

    bot.command('setmodel', (ctx) => {
        if (!isAuthorized(ctx)) return;
        const idx = parseInt(ctx.message.text.split(' ')[1]);
        if (isNaN(idx) || idx < 0 || idx >= CONFIG.openrouter.models.length) {
            return ctx.reply('Invalid model index. Use /model to see available models.');
        }
        openrouter.selectModel(CONFIG.openrouter.models[idx]);
        ctx.reply(`✅ Switched to: ${CONFIG.openrouter.models[idx]}`);
    });

    bot.command('status', async (ctx) => {
        if (!isAuthorized(ctx)) return;
        try {
            const { stdout } = await execAsync('pm2 jlist');
            const procs = JSON.parse(stdout);
            let msg = '📊 *PM2 Services*\n\n';
            for (const p of procs) {
                const emoji = p.pm2_env.status === 'online' ? '✅' : '❌';
                msg += `${emoji} ${p.name}\n`;
            }
            ctx.replyWithMarkdown(msg);
        } catch (e) {
            ctx.reply('Error: ' + e.message);
        }
    });

    bot.command('health', async (ctx) => {
        if (!isAuthorized(ctx)) return;
        try {
            const { stdout } = await execAsync('free -h && echo "---" && df -h /');
            ctx.replyWithMarkdown('```\n' + stdout + '\n```');
        } catch (e) {
            ctx.reply('Error: ' + e.message);
        }
    });

    bot.command('docker', async (ctx) => {
        if (!isAuthorized(ctx)) return;
        try {
            const { stdout } = await execAsync('docker ps --format "table {{.Names}}\t{{.Status}}"');
            ctx.replyWithMarkdown('🐳 *Docker Containers*\n```\n' + stdout + '\n```');
        } catch (e) {
            ctx.reply('Error: ' + e.message);
        }
    });

    bot.on('text', async (ctx) => {
        if (!isAuthorized(ctx)) return;
        const mode = userModes.get(ctx.from.id);
        if (!mode) return;

        await ctx.sendChatAction('typing');
        const result = await openrouter.chat(ctx.message.text, {
            systemPrompt: SYSTEM_PROMPTS[mode]
        });

        if (result.success) {
            const resp = result.response.slice(0, 4000);
            const costInfo = result.cost?.formatted || 'Free';
            ctx.reply(`${resp}\n\n_Model: ${result.model.split('/')[1]} | Cost: ${costInfo}_`, { 
                parse_mode: 'Markdown' 
            });
        } else {
            ctx.reply('❌ Error: ' + result.error);
        }
    });
}

// ============================================================================
// Start
// ============================================================================

async function start() {
    console.log('🛡️ Brotherhood Fallback System v3 starting...');
    console.log('📡 Provider: OpenRouter');

    // Check API key
    if (!CONFIG.openrouter.apiKey) {
        console.warn('⚠️  OPENROUTER_API_KEY not set! Set it in environment.');
    }

    // Check OpenRouter connection
    const isAvailable = await openrouter.isAvailable();
    console.log(`🔗 OpenRouter: ${isAvailable ? 'Connected' : 'Not connected'}`);

    // Start HTTP server
    server.listen(CONFIG.http.port, '0.0.0.0', () => {
        console.log(`📡 HTTP API running on port ${CONFIG.http.port}`);
        console.log(`   Health: http://localhost:${CONFIG.http.port}/health`);
        console.log(`   Chat:   POST http://localhost:${CONFIG.http.port}/chat`);
        console.log(`   Models: http://localhost:${CONFIG.http.port}/models`);
    });

    // Start Telegram bot if enabled
    if (bot) {
        await bot.launch();
        console.log('🤖 Telegram bot started');
    } else {
        console.log('ℹ️  Telegram bot disabled (no FALLBACK_BOT_TOKEN)');
    }

    console.log(`🧠 Default model: ${openrouter.currentModel}`);
    console.log('✅ Brotherhood Fallback ready!');

    // Graceful shutdown
    const shutdown = () => {
        console.log('\nShutting down...');
        server.close();
        if (bot) bot.stop();
        process.exit(0);
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
}

start().catch(err => {
    console.error('Fatal error:', err);
    process.exit(1);
});
