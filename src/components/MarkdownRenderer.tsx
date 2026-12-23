import React, { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Copy, Terminal } from 'lucide-react';

import { isSafeExternalUrl } from '../lib/security';

interface MarkdownRendererProps {
  content: string;
  onSendCodeToTerminal?: (code: string, lang?: string) => void;
  className?: string;
}

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({
  content,
  onSendCodeToTerminal,
  className = '',
}) => {
  return (
    <div className={`ide-prose break-words ${className}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          a({ href, children, ...props }) {
            const safeHref = isSafeExternalUrl(href, { allowMailto: true, allowHash: true })
              ? href
              : undefined;
            if (!safeHref) {
              return <span className="text-zinc-400">{children}</span>;
            }
            const isHash = safeHref.startsWith('#');
            return (
              <a
                href={safeHref}
                target={isHash ? undefined : '_blank'}
                rel={isHash ? undefined : 'noopener noreferrer'}
                {...props}
              >
                {children}
              </a>
            );
          },
          pre({ children }) {
            return <>{children}</>;
          },
          code({ className: codeClass, children, ...props }) {
            const match = /language-([\w-]+)/.exec(codeClass || '');
            const rawCode = String(children).replace(/\n$/, '');
            const isBlock = Boolean(match) || rawCode.includes('\n');
            if (!isBlock) {
              return (
                <code className={codeClass} {...props}>
                  {children}
                </code>
              );
            }
            return (
              <CodeBlock
                code={rawCode}
                language={match?.[1] || 'text'}
                onSendCodeToTerminal={onSendCodeToTerminal}
              />
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
};

interface CodeBlockProps {
  code: string;
  language: string;
  onSendCodeToTerminal?: (code: string, lang?: string) => void;
}

const CodeBlock: React.FC<CodeBlockProps> = ({ code, language, onSendCodeToTerminal }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable in restricted contexts
    }
  };

  return (
    <div className="my-2.5 overflow-hidden rounded-md border border-white/[0.08] bg-[#09090b]">
      <div className="flex items-center justify-between border-b border-white/[0.07] bg-[#16181f] px-3 py-1.5 text-[11px] text-zinc-400">
        <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">{language}</span>
        <div className="flex items-center gap-1.5">
          {onSendCodeToTerminal && (
            <button
              type="button"
              onClick={() => onSendCodeToTerminal(code, language)}
              className="flex items-center gap-1 rounded border border-emerald-500/25 bg-emerald-500/10 px-1.5 py-0.5 text-[10.5px] text-emerald-300 transition-colors hover:bg-emerald-500/20 whitespace-nowrap shrink-0"
              title="Send code block to Claude Code Terminal / Editor"
            >
              <Terminal className="h-3 w-3" />
              <span>Open in Editor</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleCopy}
            className="flex items-center gap-1 rounded border border-white/[0.08] px-1.5 py-0.5 text-[10.5px] text-zinc-300 transition-colors hover:bg-white/[0.08] whitespace-nowrap shrink-0"
            aria-label="Copy code block"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      </div>
      <pre className="overflow-x-auto p-3 text-[12px] leading-relaxed text-zinc-200 font-mono">
        <code>{code}</code>
      </pre>
    </div>
  );
};
