/**
 * Phase 17 — Domain Pack Delivery Workflow Integration.
 *
 * Maps every existing TriCode Studio domain pack onto the ONE shared
 * Phase 17 delivery engine (no separate deployment engines per category).
 */

import type { DomainPackId } from '../projects/types.js';
import type { DomainDeliveryWorkflow } from './types.js';

export const DOMAIN_DELIVERY_WORKFLOWS: Record<string, DomainDeliveryWorkflow> = {
  'software-dev': {
    domainId: 'software-dev',
    stages: ['Build', 'Test', 'Package', 'Release', 'Deploy'],
    recommendedBuildTargets: ['node_backend', 'windows_exe', 'desktop_installer'],
    recommendedDeployTargets: ['custom_server', 'container_env', 'github_pages'],
    requiresPublicApproval: true,
  },
  'web-app-dev': {
    domainId: 'web-app-dev',
    stages: ['Build', 'Validate', 'Preview', 'Stage', 'Deploy'],
    recommendedBuildTargets: ['web_spa', 'web_nextjs', 'web_static'],
    recommendedDeployTargets: ['vercel', 'netlify', 'cloudflare_pages', 'firebase_hosting'],
    requiresPublicApproval: true,
  },
  'ai-automation': {
    domainId: 'ai-automation',
    stages: ['Package', 'Configure', 'Validate', 'Deploy'],
    recommendedBuildTargets: ['node_backend', 'data_export'],
    recommendedDeployTargets: ['container_env', 'custom_server'],
    requiresPublicApproval: true,
  },
  'video-film': {
    domainId: 'video-film',
    stages: ['Edit', 'Render', 'Validate', 'Export', 'Deliver'],
    recommendedBuildTargets: ['video_export', 'subtitle_package'],
    recommendedDeployTargets: ['custom_server'],
    requiresPublicApproval: true,
  },
  'anime-production': {
    domainId: 'anime-production',
    stages: ['Shot Assembly', 'Episode Render', 'Audio/Subtitles', 'Quality Assurance', 'Final Export'],
    recommendedBuildTargets: ['animation_sequence', 'video_export', 'subtitle_package', 'blender_package'],
    recommendedDeployTargets: ['custom_server'],
    requiresPublicApproval: true,
  },
  'graphic-design': {
    domainId: 'graphic-design',
    stages: ['Design', 'Review', 'Export', 'Package', 'Deliver'],
    recommendedBuildTargets: ['design_export', 'pdf_report'],
    recommendedDeployTargets: ['cloudflare_pages'],
    requiresPublicApproval: false,
  },
  'design-2d-3d': {
    domainId: 'design-2d-3d',
    stages: ['Create', 'Validate', 'Package', 'Export'],
    recommendedBuildTargets: ['blender_package', 'asset_3d', 'design_export'],
    recommendedDeployTargets: ['custom_server'],
    requiresPublicApproval: false,
  },
  animation: {
    domainId: 'animation',
    stages: ['Animate', 'Render', 'Validate', 'Export', 'Deliver'],
    recommendedBuildTargets: ['animation_sequence', 'video_export', 'blender_package'],
    recommendedDeployTargets: ['custom_server'],
    requiresPublicApproval: true,
  },
  'audio-production': {
    domainId: 'audio-production',
    stages: ['Process', 'Validate', 'Export', 'Deliver'],
    recommendedBuildTargets: ['audio_export'],
    recommendedDeployTargets: ['custom_server'],
    requiresPublicApproval: true,
  },
  'research-docs': {
    domainId: 'research-docs',
    stages: ['Research', 'Draft', 'Cite', 'Review', 'Export'],
    recommendedBuildTargets: ['markdown_docs', 'html_report', 'pdf_report'],
    recommendedDeployTargets: ['github_pages', 'cloudflare_pages'],
    requiresPublicApproval: false,
  },
  'business-marketing': {
    domainId: 'business-marketing',
    stages: ['Prepare', 'Review', 'Approve', 'Publish'],
    recommendedBuildTargets: ['pdf_report', 'design_export', 'html_report'],
    recommendedDeployTargets: ['vercel', 'netlify'],
    requiresPublicApproval: true,
  },
  'education-learning': {
    domainId: 'education-learning',
    stages: ['Create', 'Validate', 'Package', 'Publish'],
    recommendedBuildTargets: ['html_report', 'markdown_docs', 'pdf_report'],
    recommendedDeployTargets: ['github_pages', 'netlify'],
    requiresPublicApproval: true,
  },
  'data-analysis': {
    domainId: 'data-analysis',
    stages: ['Analyze', 'Validate', 'Report', 'Export'],
    recommendedBuildTargets: ['data_export', 'html_report', 'pdf_report'],
    recommendedDeployTargets: ['custom_server'],
    requiresPublicApproval: false,
  },
  custom: {
    domainId: 'custom',
    stages: ['Prepare', 'Validate', 'Package', 'Deliver'],
    recommendedBuildTargets: ['markdown_docs', 'data_export', 'web_static'],
    recommendedDeployTargets: ['custom_server'],
    requiresPublicApproval: true,
  },
};

export function getDomainDeliveryWorkflow(domainId: DomainPackId): DomainDeliveryWorkflow {
  return DOMAIN_DELIVERY_WORKFLOWS[domainId] || {
    ...DOMAIN_DELIVERY_WORKFLOWS.custom,
    domainId,
  };
}
