import { defaultApiBase } from "./config";

const API_ORIGIN = defaultApiBase.replace(/\/$/, "");

/** One real request per API, with the shape of the answer. Values are examples. */
export const apiExamples = [
  {
    id: "email",
    label: "Email",
    summary: "Queue a transactional email. The hub picks the provider and retries.",
    request: [
      `curl ${API_ORIGIN}/api/emails \\`,
      '  -H "Authorization: Bearer $HUB_API_KEY" \\',
      '  -H "Content-Type: application/json" \\',
      "  -d '{",
      '    "from": "hello@acme.dev",',
      '    "to": "ada@example.com",',
      '    "subject": "Welcome",',
      '    "text": "Your account is ready."',
      "  }'",
    ],
    response: ["{", '  "id": "email_4c7ffca0",', '  "queued": true', "}"],
  },
  {
    id: "ai",
    label: "AI",
    summary: "One chat API in front of Anthropic, OpenAI-compatible servers and Gemini.",
    request: [
      `curl ${API_ORIGIN}/api/ai/chat \\`,
      '  -H "Authorization: Bearer $HUB_API_KEY" \\',
      '  -H "Content-Type: application/json" \\',
      "  -d '{",
      '    "model": "anthropic/claude-sonnet-5-5",',
      '    "fallbackModels": ["openai/gpt-5"],',
      '    "prompt": "Summarize this ticket in one line."',
      "  }'",
    ],
    response: [
      "{",
      '  "text": "Checkout fails for saved cards.",',
      '  "provider": "anthropic",',
      '  "usage": { "inputTokens": 412, "outputTokens": 9 },',
      '  "attempts": []',
      "}",
    ],
  },
  {
    id: "workflows",
    label: "Workflows",
    summary: "Chain AI, HTTP and email steps. Run on demand or on a schedule.",
    request: [
      `curl ${API_ORIGIN}/api/workflows/$WORKFLOW_ID/runs \\`,
      '  -H "Authorization: Bearer $HUB_API_KEY" \\',
      '  -H "Content-Type: application/json" \\',
      "  -d '{",
      '    "input": { "text": "Database is down" },',
      '    "waitMs": 20000',
      "  }'",
    ],
    response: [
      "{",
      '  "status": "succeeded",',
      '  "output": {',
      '    "summary": "Production database outage.",',
      '    "urgent": true',
      "  }",
      "}",
    ],
  },
];

function CodeLines({ lines, tone }: { lines: readonly string[]; tone: "request" | "response" }) {
  return (
    <pre className="overflow-x-auto px-5 py-5 font-mono text-[12.5px] leading-[1.85] sm:text-[13px]">
      <code>
        {lines.map((line, index) => (
          <span
            className={
              tone === "response" ? "text-signal" : index === 0 ? "text-paper" : "text-dim"
            }
            key={`${index}-${line}`}
          >
            {line}
            {"\n"}
          </span>
        ))}
      </code>
    </pre>
  );
}

/** One example: what it does, the request and the answer. */
export function ApiExample({ example }: { example: (typeof apiExamples)[number] }) {
  return (
    <>
      <p className="border-b border-line px-5 py-4 text-[14px] leading-relaxed text-dim">{example.summary}</p>
      <div className="min-w-0">
        <CodeLines lines={example.request} tone="request" />
      </div>
      <div className="min-w-0 border-t border-line bg-ink-2">
        <CodeLines lines={example.response} tone="response" />
      </div>
    </>
  );
}
