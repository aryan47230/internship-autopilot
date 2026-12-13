import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import {
  atsScore, buildEntries, checkBullet, cleanKeywords, freeTailor, matchBankEntry, techTerms, type Entry,
} from '../apps/worker/src/templates/free-tailor.ts';
import { aiConfig, jsonModelFor, ollamaJson, openAiCompatJson, parseJsonReply, type JsonModel } from '../apps/worker/src/templates/llm.ts';
import { flattenMain } from '../apps/worker/src/templates/ai-tailor.ts';
import { tailorForJob, tailorNote, type ReadyTemplate } from '../apps/worker/src/templates/run.ts';
import { addToBank, type ResumeBank } from '../apps/worker/src/templates/resume-bank.ts';
import { skillRules, withSkill } from '../apps/worker/src/templates/resume-skill.ts';
import type { Files } from '../apps/worker/src/templates/project.ts';

const fx = (f: string) => readFileSync(new URL(`./fixtures/overleaf-resume/${f}`, import.meta.url));
const project = (): Files => new Map([['main.tex', fx('main.tex')], ['projects.tex', fx('projects.tex')]]);
const job = { company: 'Rivet', role: 'Hardware Verification Intern',
  jd_text: 'Requirements: SystemVerilog testbenches, FPGA, Python scripting, timing reports. Nice to have: RISC-V, UART, SPI.\nBenefits: free lunch.' };
const bank: ResumeBank = { entries: [
  { id: 'systems_lab', name: 'Systems Lab — Undergraduate Research Assistant', claims: [
    { best: 'Ran 170 SystemVerilog regression tests nightly on the RISC-V pipeline with Verilator', n_resumes: 3, tools: ['SystemVerilog', 'Verilator'] },
    { best: 'Wrote SystemVerilog testbenches for a RISC-V pipeline, catching 9 hazard bugs', n_resumes: 4 },
  ] },
  { id: 'acme', name: 'Acme Corp — Software Intern', claims: [{ best: 'Designed React dashboards used by 40 support agents', n_resumes: 2 }] },
] };
const pdf = async (n: number) => { const d = await PDFDocument.create(); for (let i = 0; i < n; i++) d.addPage(); return Buffer.from(await d.save()); };
const onePage = async () => ({ pdf: await pdf(1), pages: 1 });

const env = { ...process.env };
afterEach(() => { process.env = { ...env }; });

describe('resume AI settings', () => {
  it('uses Settings first, then .env, and needs a key for Claude', () => {
    delete process.env.ANTHROPIC_API_KEY; delete process.env.RESUME_AI;
    expect(aiConfig(null).provider).toBe('chat');
    process.env.RESUME_AI = 'ollama';
    expect(aiConfig(null)).toMatchObject({ provider: 'ollama', model: 'qwen3:8b', ollamaUrl: 'http://localhost:11434' });
    expect(aiConfig({ provider: 'groq' })).toMatchObject({ provider: 'groq', model: 'openai/gpt-oss-120b' });
    expect(aiConfig({ provider: 'claude' }).provider).toBe('chat');
    // A model typed for Ollama doesn't follow you to Groq.
    expect(aiConfig({ provider: 'groq', model: 'qwen3:8b' }).model).toBe('openai/gpt-oss-120b');
    expect(aiConfig({ provider: 'ollama', model: 'llama3.1:8b', ollama_url: 'http://host.docker.internal:11434/' }))
      .toMatchObject({ model: 'llama3.1:8b', ollamaUrl: 'http://host.docker.internal:11434' });
    delete process.env.GROQ_API_KEY;
    expect(jsonModelFor(aiConfig({ provider: 'groq' }))).toBeNull();
  });

  it('reads JSON even when a model wraps it', () => {
    expect(parseJsonReply('{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonReply('Sure!\n```json\n{"a":2}\n```')).toEqual({ a: 2 });
    expect(parseJsonReply('Here: {"a":3} done')).toEqual({ a: 3 });
    expect(() => parseJsonReply('no json')).toThrow();
  });

  it('sends Ollama the JSON schema as `format`', async () => {
    let sent: any;
    const f = (async (url: string, init: any) => { sent = { url, body: JSON.parse(init.body) };
      return new Response(JSON.stringify({ message: { content: '{"ok":true}' } })); }) as any;
    const out = await ollamaJson({ model: 'qwen3:8b', ollamaUrl: 'http://localhost:11434' }, f)({ system: 'S', user: 'U', schema: { type: 'object' }, name: 'x' });
    expect(out).toEqual({ ok: true });
    expect(sent.url).toBe('http://localhost:11434/api/chat');
    expect(sent.body).toMatchObject({ model: 'qwen3:8b', stream: true, think: false, format: { type: 'object' } });
    expect(sent.body.messages[0]).toEqual({ role: 'system', content: 'S' });
  });

  it('reads Ollama\'s streamed answer, split anywhere', async () => {
    const lines = ['{"message":{"content":"{\\"a\\":"}}', '{"message":{"content":"[1,2]}"}}', '{"done":true,"message":{"content":""}}'].join('\n') + '\n';
    const chunks = [lines.slice(0, 7), lines.slice(7, 40), lines.slice(40)];
    const f = (async () => new Response(new ReadableStream({ start(c) { for (const x of chunks) c.enqueue(new TextEncoder().encode(x)); c.close(); } }))) as any;
    expect(await ollamaJson({ model: 'm', ollamaUrl: 'http://x' }, f)({ system: '', user: '', schema: {}, name: 'x' })).toEqual({ a: [1, 2] });
    const err = (async () => new Response('{"error":"model requires more system memory (9 GiB) than is available"}\n')) as any;
    await expect(ollamaJson({ model: 'm', ollamaUrl: 'http://x' }, err)({ system: '', user: '', schema: {}, name: 'x' })).rejects.toThrow(/more system memory/);
  });

  it('asks again without the think flag when Ollama rejects it', async () => {
    const bodies: any[] = [];
    const f = (async (_u: string, init: any) => { const b = JSON.parse(init.body); bodies.push(b);
      return 'think' in b ? new Response('{"error":"invalid think value"}', { status: 400 }) : new Response('{"message":{"content":"{}"}}'); }) as any;
    expect(await ollamaJson({ model: 'llama3.1:8b', ollamaUrl: 'http://x' }, f)({ system: '', user: '', schema: {}, name: 'x' })).toEqual({});
    expect(bodies.map((b) => 'think' in b)).toEqual([true, false]);
  });

  it('talks to a real HTTP server that is slow to answer (no fetch headers timeout)', async () => {
    const server = createServer((req, res) => {
      let body = ''; req.on('data', (d) => { body += d; });
      req.on('end', () => setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        res.write(`{"message":{"content":"{\\"model\\":\\"${JSON.parse(body).model}\\""}}\n`);
        setTimeout(() => res.end('{"message":{"content":"}"},"done":true}\n'), 30);
      }, 50));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    try {
      expect(await ollamaJson({ model: 'qwen3:8b', ollamaUrl: `http://127.0.0.1:${port}` })({ system: '', user: '', schema: {}, name: 'x' })).toEqual({ model: 'qwen3:8b' });
    } finally { server.close(); }
  });

  it('asks thinking models for low reasoning effort, and drops it when a model has none', async () => {
    const sent: any[] = [];
    const f = (async (_u: string, init: any) => { const b = JSON.parse(init.body); sent.push(b);
      return b.reasoning_effort ? new Response('{"error":{"message":"reasoning_effort is not supported by this model"}}', { status: 400 })
        : new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":1}' } }] })); }) as any;
    const m = openAiCompatJson({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'gemini-3.8-flash', label: 'Gemini', reasoningEffort: 'low' }, f);
    expect(await m({ system: '', user: '', schema: {}, name: 'n' })).toEqual({ ok: 1 });
    expect(sent.map((b) => [b.reasoning_effort, b.response_format.type])).toEqual([['low', 'json_schema'], [undefined, 'json_schema']]);
  });

  it('explains a missing Ollama model or a stopped Ollama', async () => {
    const missing = (async () => new Response('{"error":"model \\"qwen3:8b\\" not found, try pulling it first"}', { status: 404 })) as any;
    await expect(ollamaJson({ model: 'qwen3:8b', ollamaUrl: 'http://x' }, missing)({ system: '', user: '', schema: {}, name: 'x' })).rejects.toThrow(/ollama pull qwen3:8b/);
    const down = (async () => { throw new TypeError('fetch failed'); }) as any;
    await expect(ollamaJson({ model: 'm', ollamaUrl: 'http://x' }, down)({ system: '', user: '', schema: {}, name: 'x' })).rejects.toThrow(/Start the Ollama app/);
  });

  it('falls back to JSON mode when an OpenAI-compatible API refuses the schema', async () => {
    const formats: any[] = [];
    const f = (async (_u: string, init: any) => {
      const body = JSON.parse(init.body); formats.push(body.response_format);
      return body.response_format.type === 'json_schema'
        ? new Response('{"error":{"message":"response_format json_schema not supported"}}', { status: 400 })
        : new Response(JSON.stringify({ choices: [{ message: { content: '{"x":1}' } }] }));
    }) as any;
    const m = openAiCompatJson({ baseUrl: 'https://api.groq.com/openai/v1', apiKey: 'k', model: 'llama', label: 'Groq', strict: true }, f);
    expect(await m({ system: '', user: '', schema: { type: 'object' }, name: 'n' })).toEqual({ x: 1 });
    expect(formats.map((x) => x.type)).toEqual(['json_schema', 'json_object']);
    expect(formats[0].json_schema).toMatchObject({ name: 'n', strict: true });
  });
});

describe('free model tailoring', () => {
  const flat = () => flattenMain(project(), 'main.tex');

  it('finds each entry with its own bank evidence', () => {
    const entries = buildEntries(flat(), job, bank);
    expect(entries.map((e) => e.key)).toEqual(['E1', 'E2', 'E3']);
    expect(entries[0].label).toMatch(/Undergraduate Research Assistant.*Systems Lab/);
    expect(entries[0].bank?.id).toBe('systems_lab');
    // The bank claim that repeats a template bullet isn't offered twice.
    expect(entries[0].evidence.map((x) => x.text)).toContain('Ran 170 SystemVerilog regression tests nightly on the RISC-V pipeline with Verilator');
    expect(entries[0].evidence.filter((x) => /9 hazard bugs/.test(x.text))).toHaveLength(1);
    expect(entries[1].bank?.id).toBe('acme');
    expect(matchBankEntry('Projects', bank)).toBeNull();
  });

  it('keeps only keywords that are in the posting', () => {
    const kw = cleanKeywords({ required: ['SystemVerilog testbenches', 'FPGA', 'Kubernetes', 'fpga'], preferred: ['RISC-V', 'free lunch?'] }, job.jd_text);
    expect(kw).toEqual({ required: ['SystemVerilog testbenches', 'FPGA'], preferred: ['RISC-V'] });
  });

  it('scores ATS match like the skill (2x Required; skills+bullet 1, bullet .75, skills .5)', () => {
    const s = atsScore('Wrote SystemVerilog testbenches on an FPGA', 'Python, FPGA', { required: ['SystemVerilog', 'FPGA', 'Python'], preferred: ['UART'] });
    // (2*.75 + 2*1 + 2*.5 + 0) / 7
    expect(s.score).toBe(64);
    expect(s.requiredMet).toBe(3);
  });

  it('rejects bullets that add numbers, tools or content the evidence lacks', () => {
    const e: Entry = buildEntries(flat(), job, bank)[0];
    const id = e.evidence.find((x) => /9 hazard bugs/.test(x.text))!.id;
    const ok = checkBullet({ sources: [id], text: 'Verified a RISC-V pipeline with SystemVerilog testbenches, catching 9 hazard bugs' }, e, job.jd_text, new Set());
    expect(ok).toEqual([]);
    expect(checkBullet({ sources: [id], text: 'Verified a RISC-V pipeline with SystemVerilog testbenches, catching 12 hazard bugs' }, e, job.jd_text, new Set()).join())
      .toMatch(/numbers not in the cited evidence: 12/);
    expect(checkBullet({ sources: [id], text: 'Verified a RISC-V pipeline in UVM with SystemVerilog testbenches, catching 9 hazard bugs' }, e, job.jd_text, new Set()).join())
      .toMatch(/technical terms.*UVM/);
    expect(checkBullet({ sources: ['E9.1'], text: 'Verified a RISC-V pipeline with SystemVerilog testbenches, catching 9 hazard bugs' }, e, job.jd_text, new Set()).join())
      .toMatch(/isn't this entry's/);
    expect(checkBullet({ sources: [id], text: 'Leveraged SystemVerilog testbenches for a RISC-V pipeline, catching 9 hazard bugs' }, e, job.jd_text, new Set()).join())
      .toMatch(/banned word/);
    expect(checkBullet({ sources: [id], text: 'Verified a RISC-V pipeline, catching 9 hazard bugs and mentoring freshmen during weekly office hours sessions' }, e, job.jd_text, new Set()).join())
      .toMatch(/adds content/);
    expect(techTerms('Brought up STM32F446RE over I2C using Python', new Set(['Python']))).toEqual(expect.arrayContaining(['STM32F446RE', 'I2C', 'Python']));
  });

  it('rewrites from evidence, retries rejected bullets once, then keeps your own wording', async () => {
    const calls: { name: string; user: string }[] = [];
    const model: JsonModel = async ({ name, user }) => {
      calls.push({ name, user });
      const e = (k: string, bullets: { sources: string[]; text: string }[]) => ({ entry: k, bullets });
      if (name === 'tailored_resume') {
        return { required: ['SystemVerilog testbenches', 'FPGA', 'Python', 'timing reports', 'Kubernetes'], preferred: ['RISC-V', 'UART'], entries: [
          e('E1', [
            { sources: ['E1.3'], text: 'Verified a RISC-V pipeline with SystemVerilog testbenches, catching 9 hazard bugs' },
            { sources: ['E1.2'], text: 'Scripted a Python tool that turns 2 GB of FPGA timing reports into dashboards' },
            { sources: ['E1.4'], text: 'Ran 500 SystemVerilog regression tests nightly on the RISC-V pipeline with Verilator' },
          ]),
          e('E2', [{ sources: ['E2.2'], text: 'Reduced Postgres query latency by 35% by adding covering indexes' }]),
          e('E3', [
            { sources: ['E3.2'], text: 'Designed a UART and SPI controller in Verilog, verified on an Artix-7 FPGA' },
            { sources: ['E3.3'], text: 'Trained a CNN in PyTorch on Kubernetes to classify 10 kinds of PCB defects at 94% accuracy' },
          ]),
        ], questions: [{ skill: 'UVM', evidence: 'SystemVerilog testbenches' }, { skill: 'Python', evidence: 'already shown' }] };
      }
      // The retry still invents a number for E1's third bullet.
      return { entries: [
        e('E1', [
          { sources: ['E1.3'], text: 'Verified a RISC-V pipeline with SystemVerilog testbenches, catching 9 hazard bugs' },
          { sources: ['E1.2'], text: 'Scripted a Python tool that turns 2 GB of FPGA timing reports into dashboards' },
          { sources: ['E1.4'], text: 'Ran 900 SystemVerilog regression tests nightly' },
        ]),
        e('E3', [
          { sources: ['E3.2'], text: 'Designed a UART and SPI controller in Verilog, verified on an Artix-7 FPGA' },
          { sources: ['E3.3'], text: 'Trained a CNN in PyTorch to classify 10 kinds of PCB defects at 94% accuracy' },
        ]),
      ], questions: [] };
    };
    const r = await freeTailor(project(), 'main.tex', job, { json: model, bank });
    // One call for keywords and bullets, one retry for the entries with rejected bullets.
    expect(calls.map((c) => c.name)).toEqual(['tailored_resume', 'tailored_bullets']);
    // Only the posting text and evidence go to the model, not the benefits section.
    expect(calls[0].user).not.toContain('free lunch');
    expect(calls[0].user).toContain('[E1.4] Ran 170 SystemVerilog regression tests');
    expect(calls[1].user).toMatch(/REJECTED[\s\S]*numbers not in the cited evidence: 500/);
    expect(calls[1].user).toContain('Required: SystemVerilog testbenches; FPGA; Python; timing reports\n');
    expect(calls[1].user).not.toContain('### E2');
    const main = r.files.get('main.tex')!.toString();
    expect(main).toContain('\\resumeItem{Verified a RISC-V pipeline with SystemVerilog testbenches, catching 9 hazard bugs}');
    expect(main).toContain('\\resumeItem{Scripted a Python tool');
    expect(main).toContain('94\\% accuracy');
    expect(main.slice(main.indexOf('begin{document}'))).not.toMatch(/\b(500|900)\b|Kubernetes/);
    // E2 got one valid bullet, so its other original bullet fills it back to two, word for word.
    expect(main).toContain('\\resumeItem{Reduced Postgres query latency by 35\\% by adding covering indexes}');
    expect(main).toContain('\\resumeItem{Designed React dashboards used by 40 support agents to triage tickets}');
    expect(main).toContain('\\newcommand{\\resumeItem}');
    expect(main).toContain('Python, C++, SystemVerilog, SQL');
    expect(r.keywords.required).not.toContain('Kubernetes');
    expect(r.changes[0]).toMatch(/^ATS keyword match \d+% → \d+% \(Required \d\/4 met\)$/);
    expect(r.changes.join('\n')).toContain('To confirm: did you use UVM?');
    expect(r.changes.join('\n')).not.toContain('did you use Python');
    expect(r.changes.join('\n')).toMatch(/Undergraduate Research Assistant: 3 bullets/);
  });

  it('tailorForJob uses the free model and falls back with a clear warning', async () => {
    const chosen: ReadyTemplate = { id: 'hw', name: 'Hardware', main_file: 'main.tex', dir: 'x', files: project(), text: flattenMain(project(), 'main.tex'), isDefault: true };
    const good: JsonModel = async () => ({ required: ['FPGA'], preferred: [], entries: [{ entry: 'E1', bullets: [{ sources: ['E1.3'], text: 'Verified a RISC-V pipeline with SystemVerilog testbenches, catching 9 hazard bugs' }] }], questions: [] });
    const t = await tailorForJob({ chosen, others: [] }, job, { json: good, compile: onePage });
    expect(t.ai).toBe(true);
    expect(tailorNote('Hardware', t)).toMatch(/Free model tailored your Overleaf resume "Hardware".*checked against your own resumes/);
    const down: JsonModel = async () => { throw new Error('Ollama is not reachable at http://localhost:11434 (ECONNREFUSED). Start the Ollama app, then try again.'); };
    const f = await tailorForJob({ chosen, others: [] }, job, { json: down, compile: onePage });
    expect(f.ai).toBe(false);
    expect(f.warnings[0]).toMatch(/wasn't used \(Ollama is not reachable/);
  });
});

describe('lab equipment claims', () => {
  it('needs the cited evidence to name the equipment', () => {
    const e: Entry = { key: 'E1', label: 'ECE 110', name: 'ECE 110', target: 2, group: { bullets: [], sep: '\n' }, notes: [], bank: null,
      evidence: [{ id: 'E1.1', from: 'bank', text: 'Measured RC circuits with oscilloscopes, DMMs and waveform generators' }] };
    expect(checkBullet({ sources: ['E1.1'], text: 'Characterized RC circuits with an oscilloscope, DMM and waveform generator' }, e, '', new Set())).toEqual([]);
    expect(checkBullet({ sources: ['E1.1'], text: 'Characterized RC circuits with an oscilloscope after soldering the boards' }, e, '', new Set()).join())
      .toMatch(/lab equipment or skills not in the cited evidence: soldering/);
  });
});

describe('formatting and the resume bank', () => {
  const twoLabs = String.raw`\documentclass{article}\begin{document}
\section{Projects}
\resumeProjectHeading{\showcase SLC-3.2: Multicycle FPGA Processor}{https://x/slc3.html}{SystemVerilog}{Oct 2026}
\begin{itemize}
  \item Implemented a 16-bit LC-3 datapath with an ALU and a control FSM
\end{itemize}
\resumeProjectHeading{AXI HDMI Text Display Controller}{https://x/ece385.html}{SystemVerilog}{Nov 2026}
\begin{itemize}
  \item Built an HDMI pixel datapath with font ROM glyphs
\end{itemize}
\end{document}`;
  const labsBank: ResumeBank = { entries: [{ id: 'ece385_labs', name: 'ECE 385 Digital Systems Lab', claims: [
    { best: 'Traced seven LC-3 programs in simulation to validate the multicycle datapath at 106 MHz', n_resumes: 2 },
    { best: 'Integrated an AXI4-Lite peripheral with MicroBlaze to drive an 80-by-30 HDMI text display', n_resumes: 2 },
  ] }] };
  const labsJob = { company: 'X', role: 'FPGA Intern', jd_text: 'FPGA, SystemVerilog, HDMI, AXI4-Lite, LC-3, datapath, simulation' };

  it('names entries by their own heading and gives a shared bank claim to one entry only', () => {
    const labsBank2: ResumeBank = { entries: [{ ...labsBank.entries[0], name: 'ECE 385 Digital Systems Lab: SLC-3 LC-3 FPGA HDMI AXI' }] };
    const [a, b] = buildEntries(twoLabs, labsJob, labsBank2);
    expect(a.name).toBe('SLC-3.2: Multicycle FPGA Processor');
    expect(b.name).toBe('AXI HDMI Text Display Controller');
    expect(a.bank?.id).toBe('ece385_labs');
    expect(b.bank?.id).toBe('ece385_labs');
    expect(a.evidence.map((x) => x.text).join()).toContain('LC-3 programs');
    expect(a.evidence.map((x) => x.text).join()).not.toContain('AXI4-Lite');
    expect(b.evidence.map((x) => x.text).join()).toContain('AXI4-Lite');
    expect(b.evidence.map((x) => x.text).join()).not.toContain('LC-3 programs');
    expect(a.target).toBe(2);
  });

  it('rejects the same bullet in two entries', async () => {
    const bank2: ResumeBank = { entries: [] };
    const text = 'Implemented a 16-bit LC-3 datapath with an ALU and a control FSM on the FPGA';
    const calls: string[] = [];
    const model: JsonModel = async ({ name, user }) => {
      calls.push(user);
      return { required: [], preferred: [], questions: [], entries: [
        { entry: 'E1', bullets: [{ sources: ['E1.1'], text }] },
        { entry: 'E2', bullets: [{ sources: ['E2.1'], text: 'Built an HDMI pixel datapath with font ROM glyphs for the display' }, { sources: ['E2.1'], text }] },
      ] };
    };
    await freeTailor(new Map([['main.tex', Buffer.from(twoLabs)]]), 'main.tex', labsJob, { json: model, bank: bank2 });
    expect(calls[1]).toMatch(/repeats a bullet from another entry|technical terms|isn't this entry's/);
  });

  it('asks for up to 4 bullets when the evidence allows, so the page fills', () => {
    const entries = buildEntries(flattenMain(project(), 'main.tex'), job, bank);
    expect(entries[0].target).toBe(4);
    expect(entries[1].target).toBe(2);
  });

  it('takes only the writing rules from the tailored-resume skill', () => {
    const md = `---\nname: tailored-resume\n---\n# Tailored resume\nIntro.\n## Golden rules\n- **Never invent.**\n## Aryan's standing facts (verify if stale)\n- Title is Software Quality Intern.\n## Workflow\n### 1. Gather inputs\nStage the JSON.\n### 5. Write the content\nXYZ bullets.\n## Template (keep exactly)\n\`\`\`latex\n\\documentclass{article}\n\`\`\`\n`;
    const r = skillRules(md);
    expect(r).toContain('GOLDEN RULES');
    expect(r).toContain('Software Quality Intern');
    expect(r).toContain('XYZ bullets');
    expect(r).not.toMatch(/Gather inputs|documentclass|Template/);
    expect(withSkill('SYS', r)).toMatch(/^SYS\n\nTHE STUDENT'S OWN RESUME RULES/);
    expect(withSkill('SYS', '')).toBe('SYS');
  });

  it('adds checked rewrites to the bank as new wordings, with a daily backup', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bank-w-'));
    const path = join(dir, 'master_resume_bank.json');
    writeFileSync(path, JSON.stringify({ owner: 'A', entries: [{ id: 'acme', name: 'Acme', claims: [{ best: 'Designed React dashboards used by 40 support agents', variants: [] }] }] }));
    const n = addToBank([
      { entryId: 'acme', claimBest: 'Designed React dashboards used by 40 support agents', text: 'Built React dashboards that 40 support agents use to triage tickets' },
      { entryId: 'acme', claimBest: 'Designed React dashboards used by 40 support agents', text: 'Designed React dashboards used by 40 support agents' },
      { entryId: 'acme', original: 'Reduced Postgres query latency by 35% with covering indexes', text: 'Cut Postgres query latency by 35% by adding covering indexes' },
      { entryId: 'nope', claimBest: 'x', text: 'y' },
    ], 'Internship Autopilot: X', path, new Date('2026-12-13T12:00:00Z'));
    expect(n).toBe(2);
    const b = JSON.parse(readFileSync(path, 'utf8'));
    expect(b.owner).toBe('A');
    expect(b.entries[0].claims[0].best).toBe('Designed React dashboards used by 40 support agents');
    expect(b.entries[0].claims[0].variants).toEqual(['Built React dashboards that 40 support agents use to triage tickets']);
    expect(b.entries[0].claims[1]).toMatchObject({ best: 'Reduced Postgres query latency by 35% with covering indexes', variants: ['Cut Postgres query latency by 35% by adding covering indexes'] });
    expect(readdirSync(dir)).toContain('master_resume_bank.backup-2026-12-13.json');
    process.env.RESUME_BANK_WRITE = 'off';
    expect(addToBank([{ entryId: 'acme', claimBest: 'Designed React dashboards used by 40 support agents', text: 'Another wording of the dashboards' }], 's', path)).toBe(0);
  });
});
