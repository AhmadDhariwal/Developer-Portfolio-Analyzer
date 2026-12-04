const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const axios = require('axios');
const { GoogleGenerativeAI } = require('@google/generative-ai');

const names = {
  gemini: 'gemini-fixture',
  openai: 'gpt-fixture',
  groq: 'openai/gpt-oss-fixture',
  anthropic: 'claude-fixture',
  xai: 'grok-fixture'
};

function installProviders({ input, output, onDispatch = () => {} }) {
  const manager = require('../../core/ai/aiProviderManager');
  manager.getProviderState = () => ({
    settings: { enabled: true, provider: 'gemini' },
    states: Object.fromEntries(
      Object.entries(names).map(([provider, model]) => [
        provider,
        { enabled: true, models: [model], apiKey: 'fixture-secret-key' }
      ])
    )
  });
  const calls = [];
  const register = (provider, prompt) => {
    calls.push({ provider, prompt });
    onDispatch(provider, prompt);
    return calls.filter((entry) => entry.provider === provider && entry.prompt === prompt).length;
  };
  axios.post = async (url, body) => {
    const provider = Object.keys(names).find((key) =>
      new URL(url).hostname.split('.').includes(key === 'xai' ? 'x' : key)
    );
    assert.ok(provider);
    const prompt = body.messages.at(-1).content;
    const count = register(provider, prompt);
    if (prompt.startsWith('held')) return new Promise(() => {});
    if (prompt.startsWith('ambiguous'))
      throw Object.assign(Error('fixture-private-error'), { code: 'ECONNRESET' });
    if (prompt.startsWith('retry') && count === 1)
      throw Object.assign(Error('fixture-private-error'), { response: { status: 503 } });
    await delay(8);
    const text =
      prompt.startsWith('fallback') && provider === 'openai' ? 'not json' : '{"real":true}';
    if (provider === 'anthropic')
      return {
        data: {
          model: body.model,
          content: [{ text }],
          stop_reason: 'end_turn',
          usage: {
            input_tokens: input - 10,
            output_tokens: output - 2,
            cache_read_input_tokens: 10
          }
        }
      };
    return {
      data: {
        model: body.model,
        choices: [{ finish_reason: 'stop', message: { content: text } }],
        ...(!prompt.startsWith('missing') && {
          usage: {
            prompt_tokens: input,
            completion_tokens: output,
            ...(provider === 'xai' && { prompt_tokens_details: { cached_tokens: 5 } })
          }
        })
      }
    };
  };
  GoogleGenerativeAI.prototype.getGenerativeModel = function () {
    return {
      async generateContent(prompt) {
        register('gemini', prompt);
        return {
          response: {
            modelVersion: names.gemini,
            usageMetadata: {
              promptTokenCount: input,
              candidatesTokenCount: output - 2,
              thoughtsTokenCount: 2
            },
            text: () => '{"real":true}'
          }
        };
      }
    };
  };
  return { calls, manager };
}

if (require.main === module) {
  (async () => {
    assert.match(process.env.F1_TEST_MONGO, /^mongodb:\/\/127\.0\.0\.1:/);
    const mongoose = require('mongoose');
    await mongoose.connect(process.env.F1_TEST_MONGO);
    await require('../../core/ai/models/aiProviderAdmission').init();
    const mode = process.argv[2];
    const { manager } = installProviders({
      input: Number(process.env.F1_TEST_INPUT),
      output: Number(process.env.F1_TEST_OUTPUT),
      onDispatch: () => process.send({ type: 'dispatched' })
    });
    const User = require('../../modules/auth/models/user');
    const { authorizedAiScope } = require('../../core/ai/aiUsageScope');
    const account = await User.findById(process.env.F1_TEST_ACTOR);
    const result = await manager.execute(mode === 'held' ? 'held-in-worker' : 'worker-call', {
      retries: 0,
      feature: 'weekly-report',
      timeoutMs: 3000,
      requestPolicy: { allowedProviders: ['openai'] },
      accountingScope: authorizedAiScope(account, 'worker')
    });
    assert.equal(result.ok, true);
    await delay(350);
    await mongoose.disconnect();
    process.disconnect();
  })().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = { installProviders };
