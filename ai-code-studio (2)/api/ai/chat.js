// Vercel serverless function: POST /api/ai/chat
// Vercel-де server.ts іске қосылмайды, сондықтан ИИ-чат осы файл арқылы жұмыс істейді.
// Кілт: Vercel → Settings → Environment Variables → GEMINI_API_KEY
import { GoogleGenAI, ThinkingLevel } from '@google/genai';

export const config = { maxDuration: 60 };

function createAiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function buildSystemInstruction(code, consoleLogs, projectName, mode = 'chat') {
  const html = (code.html ?? '').slice(0, 24000);
  const css = (code.css ?? '').slice(0, 24000);
  const js = (code.js ?? '').slice(0, 24000);

  const recentLogs = consoleLogs
    .slice(-15)
    .map((entry) => `[${String(entry.level).toUpperCase()}] ${entry.message}`)
    .join('\n');

  const threeDInstructions =
    mode === '3d-generator'
      ? [
          '',
          '=== 3D MODEL GENERATOR MODE (ACTIVE) ===',
          'The user is providing a topic/subject and wants you to IMMEDIATELY generate a complete, working, interactive 3D model of that topic using Three.js so it renders live in the preview.',
          'Follow these strict rules:',
          '1. Reply in the SAME language the user wrote in (e.g., Kazakh, Russian, or English).',
          '2. Do NOT ask further clarifying questions before coding — immediately generate all three complete runnable code blocks: ```html, ```css, and ```javascript.',
          '3. In the ```html block, include a container (<div id="scene-container"></div>), a minimal glassmorphic HUD showing the topic title and drag/zoom hint, and these exact script tags BEFORE user JS runs:',
          '   <script src="https://cdn.jsdelivr.net/npm/three@0.147.0/build/three.min.js"></script>',
          '   <script src="https://cdn.jsdelivr.net/npm/three@0.147.0/examples/js/controls/OrbitControls.js"></script>',
          '4. In the ```css block, style html, body, and #scene-container to fill 100% viewport (margin: 0; overflow: hidden) with a dark atmospheric background and clean HUD styling (pointer-events: none).',
          '5. In the ```javascript block:',
          '   - Use global THREE and THREE.OrbitControls (NEVER use ES module `import` statements).',
          '   - Build a detailed, recognizable, multi-part 3D model of the user topic using THREE.Group and 8-25+ composed geometries (SphereGeometry, BoxGeometry, CylinderGeometry, ConeGeometry, TorusGeometry, etc.) with well-proportioned coordinates and distinct MeshStandardMaterial colors/roughness/metalness.',
          '   - Include proper lighting (AmbientLight, HemisphereLight, DirectionalLight) and a subtle ground/pedestal or starfield when fitting.',
          '   - Configure THREE.OrbitControls(camera, renderer.domElement) with enableDamping = true so the user can rotate and zoom smoothly.',
          '   - Include a requestAnimationFrame loop with gentle idle motion and a window resize listener.',
          '   - Write 100% complete, bug-free runnable code with no TODOs or placeholders.',
        ]
      : [];

  return [
    'You are the integrated AI coding assistant inside AI Code Studio, a browser-based HTML, CSS, and JavaScript code playground.',
    'Your role is to help developers write, understand, debug, and improve their web projects.',
    'Always reply in the same language as the user (Kazakh, Russian, English, etc.).',
    '',
    'Capabilities & Response Guidelines:',
    '- Answer programming questions clearly with concise, accurate explanations.',
    '- Explain HTML, CSS, and JavaScript behavior directly referencing the user code below.',
    '- Identify syntax errors, runtime exceptions, layout issues, or accessibility problems.',
    '- Suggest concrete improvements for clean code, responsiveness, performance, and visual polish.',
    '- When providing code that can be applied directly to one of the editor tabs, use standard Markdown fenced blocks labeled strictly with ```html, ```css, or ```javascript (complete runnable snippets for that tab work best).',
    '- Be direct and practical. Do not invent fake APIs or claim code was executed unless shown in the console output below.',
    ...threeDInstructions,
    '',
    `Current Project Name: ${projectName || 'Untitled Project'}`,
    '',
    '=== CURRENT HTML ===',
    html || '<!-- empty -->',
    '',
    '=== CURRENT CSS ===',
    css || '/* empty */',
    '',
    '=== CURRENT JAVASCRIPT ===',
    js || '// empty',
    '',
    recentLogs
      ? `=== RECENT SANDBOX CONSOLE OUTPUT ===\n${recentLogs}`
      : '=== RECENT SANDBOX CONSOLE OUTPUT ===\nNo console output recorded.',
  ].join('\n');
}

function extractReadableError(err) {
  if (err && typeof err === 'object') {
    const status = typeof err.status === 'number' ? err.status : 500;
    const rawMsg =
      typeof err.message === 'string'
        ? err.message
        : 'Failed to generate a response from the AI service.';

    if (status === 400 || rawMsg.includes('API_KEY_INVALID')) {
      return { status: 400, isTransient: false, message: 'Invalid API key. Please check GEMINI_API_KEY in Vercel → Settings → Environment Variables.' };
    }
    if (status === 403 || rawMsg.includes('PERMISSION_DENIED')) {
      return { status: 403, isTransient: false, message: 'Permission denied by the AI service. Please check your GEMINI_API_KEY.' };
    }
    if (status === 429 || rawMsg.includes('RESOURCE_EXHAUSTED')) {
      return { status: 429, isTransient: true, message: 'Rate limit reached. Please wait a moment and try again.' };
    }
    if (status === 503 || rawMsg.includes('UNAVAILABLE') || rawMsg.includes('high demand')) {
      return { status: 503, isTransient: true, message: 'AI service is temporarily busy. Please try again in a few seconds.' };
    }
    return { status, isTransient: status >= 500, message: rawMsg };
  }
  return { status: 500, isTransient: false, message: 'Unexpected server error while contacting AI service.' };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed. Use POST.' });
    return;
  }

  let body = req.body ?? {};
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = {}; }
  }

  const messages = Array.isArray(body.messages) ? body.messages : [];
  const code = body.code && typeof body.code === 'object' ? body.code : {};
  const consoleLogs = Array.isArray(body.consoleLogs) ? body.consoleLogs : [];

  const sanitizedMessages = messages
    .filter(
      (m) =>
        m &&
        (m.role === 'user' || m.role === 'assistant') &&
        typeof m.content === 'string' &&
        m.content.trim().length > 0
    )
    .slice(-20);

  if (sanitizedMessages.length === 0) {
    res.status(400).json({ error: 'At least one non-empty message is required.' });
    return;
  }

  const ai = createAiClient();
  if (!ai) {
    res.status(503).json({
      error: 'AI Assistant is not configured. Add GEMINI_API_KEY in Vercel → Settings → Environment Variables, then Redeploy.',
    });
    return;
  }

  const mode = body.mode === '3d-generator' ? '3d-generator' : 'chat';
  const systemInstruction = buildSystemInstruction(code, consoleLogs, body.projectName, mode);
  const contents = sanitizedMessages.map((msg) => ({
    role: msg.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: msg.content }],
  }));

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  res.write(': connected\n\n');

  let closed = false;
  res.on('close', () => {
    if (!res.writableEnded) closed = true;
  });

  const attempts = [
    { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW, delayMs: 0 },
    { model: 'gemini-3.1-flash-lite', delayMs: 150 },
    { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW, delayMs: 600 },
  ];

  let lastError = null;
  let succeeded = false;

  try {
    for (const attempt of attempts) {
      if (closed) break;
      if (attempt.delayMs > 0) await sleep(attempt.delayMs);
      if (closed) break;

      try {
        const stream = await ai.models.generateContentStream({
          model: attempt.model,
          contents,
          config: attempt.thinkingLevel
            ? { systemInstruction, thinkingConfig: { thinkingLevel: attempt.thinkingLevel } }
            : { systemInstruction },
        });

        let emittedChars = 0;
        for await (const chunk of stream) {
          if (closed) break;
          const text = chunk.text;
          if (text) {
            emittedChars += text.length;
            res.write(`data: ${JSON.stringify({ text })}\n\n`);
          }
        }

        if (emittedChars > 0) {
          succeeded = true;
          break;
        }
      } catch (err) {
        lastError = err;
        const parsed = extractReadableError(err);
        console.warn(`AI attempt (${attempt.model}) failed:`, parsed.message);
        if (!parsed.isTransient) break;
      }
    }

    if (!closed && !succeeded) {
      const parsed = lastError
        ? extractReadableError(lastError)
        : { message: 'AI returned an empty response. Please try again.' };
      res.write(`data: ${JSON.stringify({ error: parsed.message })}\n\n`);
    }

    if (!closed) res.write('data: [DONE]\n\n');
  } finally {
    if (!res.writableEnded) res.end();
  }
}
