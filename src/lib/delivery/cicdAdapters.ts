/**
 * Phase 17 — CI/CD Configuration Security Inspector & Safe Template Generator.
 *
 * Never embeds secrets inside workflow files and never auto-pushes or triggers
 * production workflows without explicit authorization.
 */

import type { CiCdProviderKind, CiCdSecurityFinding, CiCdWorkflowCheck } from './types.js';

export function inspectCiWorkflowSecurity(
  provider: CiCdProviderKind,
  rawYaml: string
): CiCdWorkflowCheck {
  const text = rawYaml || '';
  const findings: CiCdSecurityFinding[] = [];

  if (!text.trim()) {
    return {
      provider,
      valid: false,
      safeToRun: false,
      findings: [{ severity: 'critical', rule: 'empty_config', detail: 'CI configuration is empty.' }],
      summary: 'Invalid empty workflow configuration.',
    };
  }

  // Flag hardcoded secret patterns
  if (/(AIza[0-9A-Za-z_-]{20,}|ghp_[0-9A-Za-z]{20,}|sk-[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|VAULT_MASTER_KEY\s*[:=]\s*['"]?[0-9a-f]{32,})/i.test(text)) {
    findings.push({
      severity: 'critical',
      rule: 'hardcoded_secret',
      detail: 'Detected a potential hardcoded API key or token. Use CI secrets instead.',
    });
  }

  if (/curl\s+[^|\n]+\|\s*(sh|bash)/i.test(text)) {
    findings.push({
      severity: 'critical',
      rule: 'pipe_to_shell',
      detail: 'Unverified remote script piped directly to shell.',
    });
  }

  if (/pull_request_target/i.test(text) && /secrets\./i.test(text)) {
    findings.push({
      severity: 'critical',
      rule: 'pr_target_secret_exposure',
      detail: 'pull_request_target combined with secrets risks untrusted fork exfiltration.',
    });
  }

  if (/permissions:\s*write-all/i.test(text)) {
    findings.push({
      severity: 'warning',
      rule: 'excessive_permissions',
      detail: 'Avoid write-all permissions; scope least-privilege permissions per job.',
    });
  }

  const hasCritical = findings.some((f) => f.severity === 'critical');
  return {
    provider,
    valid: text.trim().length > 0,
    safeToRun: !hasCritical,
    findings,
    summary: hasCritical
      ? `Blocked: ${findings.length} security issue(s) found (critical findings present).`
      : findings.length > 0
      ? `Review recommended: ${findings.length} warning(s).`
      : 'Passed baseline CI/CD security checks.',
  };
}

export function generateSafeCiWorkflowTemplate(params: {
  provider: 'github_actions' | 'gitlab_ci';
  nodeVersion?: string;
  includeDeployApprovalNote?: boolean;
}): string {
  const nodeVer = params.nodeVersion || '22';
  if (params.provider === 'gitlab_ci') {
    return [
      `image: node:${nodeVer}`,
      '',
      'stages:',
      '  - verify',
      '  - build',
      '',
      'verify:',
      '  stage: verify',
      '  script:',
      '    - npm ci',
      '    - npm run lint',
      '',
      'build:',
      '  stage: build',
      '  script:',
      '    - npm run build',
      '  artifacts:',
      '    paths:',
      '      - dist/',
      params.includeDeployApprovalNote !== false
        ? '# Deploy stage intentionally omitted until manual approval & CI variables are configured.'
        : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  return [
    'name: CI Build & Verify',
    'on:',
    '  push:',
    '    branches: [main]',
    '  pull_request:',
    '    branches: [main]',
    '',
    'permissions:',
    '  contents: read',
    '',
    'jobs:',
    '  build:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - uses: actions/checkout@v4',
    '      - uses: actions/setup-node@v4',
    '        with:',
    `          node-version: '${nodeVer}'`,
    '          cache: npm',
    '      - run: npm ci',
    '      - run: npm run lint',
    '      - run: npm run build',
    params.includeDeployApprovalNote !== false
      ? '      # Production deployment requires explicit environment approval & ${{ secrets.* }}.'
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}
