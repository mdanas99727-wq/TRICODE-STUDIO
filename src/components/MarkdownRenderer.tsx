import React, { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Copy, ExternalLink, Terminal } from 'lucide-react';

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
          img({ src, alt }) {
            const rawSrc = typeof src === 'string' ? src.trim() : '';
            const safeSrc = isSafeExternalUrl(rawSrc) ? rawSrc : undefined;
            const label = (typeof alt === 'string' && alt.trim()) || '';
            let hostLabel = '';
            if (safeSrc) {
              try {
                hostLabel = new URL(safeSrc).hostname;
              } catch {
                hostLabel = '';
              }
            }
            if (!safeSrc) {
              return (
                <span className="inline-flex items-center gap-1 rounded border border-tc-border bg-tc-panel px-2 py-0.5 text-[11px] text-tc-muted">
                  Blocked image{label ? `: ${label}` : ''}
                </span>
              );
            }
            return (
              <a
                href={safeSrc}
                target="_blank"
                rel="noopener noreferrer"
                data-markdown-image-link="true"
                className="inline-flex items-center gap-1.5 rounded-lg border border-tc-border bg-tc-panel px-2.5 py-1 text-[11.5px] text-tc-text-2 transition-colors hover:border-tc-border-strong hover:text-tc-text"
                title={`External image not auto-loaded for privacy & security: ${safeSrc}`}
              >
                <ExternalLink className="h-3 w-3 shrink-0 text-tc-muted" />
                <span>
                  External image (click to open){label ? `: ${label}` : hostLabel ? ` · ${hostLabel}` : ''}
                </span>
              </a>
            );
          },
          a({ href, children, ...props }) {
            const safeHref = isSafeExternalUrl(href, { allowMailto: true, allowHash: true })
              ? href
              : undefined;
            if (!safeHref) {
              return <span className="text-tc-muted">{children}</span>;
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
    <div className="my-3 overflow-hidden rounded-xl border border-tc-border bg-tc-canvas tc-shadow-sm">
      <div className="flex items-center justify-between border-b border-tc-border bg-tc-panel px-3.5 py-2 text-[11px] text-tc-muted">
        <span className="font-mono text-[10.5px] font-medium text-tc-text-2">{language}</span>
        <div className="flex items-center gap-1.5">
          {onSendCodeToTerminal && (
            <button
              type="button"
              onClick={() => onSendCodeToTerminal(code, language)}
              className="flex items-center gap-1 rounded-md border border-tc-accent/30 bg-tc-accent-soft px-2 py-0.5 text-[10.5px] font-medium text-tc-accent-text transition-colors hover:border-tc-accent/50 whitespace-nowrap shrink-0"
              title="Send code block to Claude Code Terminal / Editor"
            >
              <Terminal className="h-3 w-3" />
              <span>Open in Editor</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleCopy}
            className="flex items-center gap-1 rounded-md border border-tc-border bg-tc-surface px-2 py-0.5 text-[10.5px] text-tc-text-2 transition-colors hover:bg-tc-hover hover:text-tc-text whitespace-nowrap shrink-0"
            aria-label="Copy code block"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      </div>
      <pre className="overflow-x-auto p-3.5 text-[12px] leading-relaxed text-tc-text font-mono">
        <code>{code}</code>
      </pre>
    </div>
  );
};
