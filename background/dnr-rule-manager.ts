import {
  getDynamicRulesSafe,
  getMaxDynamicRulesQuota,
  hasDeclarativeNetRequestSupport,
  logDevWarning,
  updateDynamicRulesSafe,
} from '../browser/browser-adapter';
import type { NativeDnrRule } from '../browser/browser-types';
import { type CompiledDnrRuleSpec } from '../engine/website-protection-engine';
import { WEBSITE_LIMITS } from '../shared/constants';
import type { WebsiteDnrSyncStatus } from '../shared/types';

function isManagedWebsiteRuleId(ruleId: number): boolean {
  return (
    ruleId >= WEBSITE_LIMITS.MIN_DYNAMIC_RULE_ID &&
    ruleId <= WEBSITE_LIMITS.MAX_DYNAMIC_RULE_ID
  );
}

export function buildNativeDnrRule(
  spec: CompiledDnrRuleSpec,
  useRedirect: boolean
): NativeDnrRule {
  if (spec.actionType === 'allow') {
    return {
      id: spec.id,
      priority: spec.priority,
      action: { type: 'allow' },
      condition: {
        urlFilter: spec.urlFilter,
        isUrlFilterCaseSensitive: spec.isUrlFilterCaseSensitive,
        resourceTypes: [...spec.resourceTypes],
      },
    };
  }

  if (useRedirect && spec.redirectPath) {
    return {
      id: spec.id,
      priority: spec.priority,
      action: {
        type: 'redirect',
        redirect: {
          extensionPath: spec.redirectPath,
        },
      },
      condition: {
        urlFilter: spec.urlFilter,
        isUrlFilterCaseSensitive: spec.isUrlFilterCaseSensitive,
        resourceTypes: [...spec.resourceTypes],
      },
    };
  }

  return {
    id: spec.id,
    priority: spec.priority,
    action: { type: 'block' },
    condition: {
      urlFilter: spec.urlFilter,
      isUrlFilterCaseSensitive: spec.isUrlFilterCaseSensitive,
      resourceTypes: [...spec.resourceTypes],
    },
  };
}

function rulesAreEquivalent(a: NativeDnrRule, b: NativeDnrRule): boolean {
  return (
    a.id === b.id &&
    a.priority === b.priority &&
    a.action.type === b.action.type &&
    (a.action.redirect?.extensionPath ?? '') === (b.action.redirect?.extensionPath ?? '') &&
    a.condition.urlFilter === b.condition.urlFilter &&
    (a.condition.isUrlFilterCaseSensitive ?? true) ===
      (b.condition.isUrlFilterCaseSensitive ?? true) &&
    a.condition.resourceTypes.join(',') === b.condition.resourceTypes.join(',')
  );
}

/**
 * Reconciles desired WebsiteProtectionEngine DNR specs against browser dynamic rules.
 * Manages strictly rule IDs inside [MIN_DYNAMIC_RULE_ID, MAX_DYNAMIC_RULE_ID],
 * leaving unrelated rules untouched, and falls back to native `block` if `redirect`
 * is rejected by a browser target.
 */
export class DnrRuleManager {
  private lastStatus: WebsiteDnrSyncStatus = {
    supported: false,
    redirectSupported: false,
    mode: 'unsupported',
    activeBlockRules: 0,
    activeAllowRules: 0,
    lastSyncedAt: 0,
  };

  getLastStatus(): WebsiteDnrSyncStatus {
    return this.lastStatus;
  }

  getDynamicRuleLimit(): number {
    return hasDeclarativeNetRequestSupport() ? getMaxDynamicRulesQuota() : 5000;
  }

  async syncSpecs(
    specs: CompiledDnrRuleSpec[],
    truncatedCount = 0
  ): Promise<WebsiteDnrSyncStatus> {
    if (!hasDeclarativeNetRequestSupport()) {
      this.lastStatus = {
        supported: false,
        redirectSupported: false,
        mode: 'unsupported',
        activeBlockRules: 0,
        activeAllowRules: 0,
        lastSyncedAt: Date.now(),
        error: 'Browser declarativeNetRequest API unavailable.',
      };
      return this.lastStatus;
    }

    const existingResult = await getDynamicRulesSafe();
    if (!existingResult.ok) {
      this.lastStatus = {
        supported: false,
        redirectSupported: false,
        mode: 'unsupported',
        activeBlockRules: 0,
        activeAllowRules: 0,
        lastSyncedAt: Date.now(),
        error: existingResult.error ?? 'Failed to inspect dynamic rules.',
      };
      return this.lastStatus;
    }

    const managedExisting = existingResult.rules.filter((rule) =>
      isManagedWebsiteRuleId(rule.id)
    );

    const applyWithRedirect = await this.applyDiff(managedExisting, specs, true);
    if (applyWithRedirect.ok) {
      const allowCount = specs.filter((s) => s.actionType === 'allow').length;
      const blockCount = specs.length - allowCount;
      this.lastStatus = {
        supported: true,
        redirectSupported: true,
        mode: 'dnr_redirect',
        activeBlockRules: blockCount,
        activeAllowRules: allowCount,
        lastSyncedAt: Date.now(),
        error:
          truncatedCount > 0
            ? `Browser dynamic rule limit reached; ${truncatedCount} rule(s) omitted.`
            : undefined,
      };
      return this.lastStatus;
    }

    // Redirect failed: retry atomically with native `block` rules so network protection stays intact.
    logDevWarning(
      'DNR redirect sync rejected; falling back to native block rules',
      applyWithRedirect.error
    );

    const refreshed = await getDynamicRulesSafe();
    const currentManaged = refreshed.ok
      ? refreshed.rules.filter((rule) => isManagedWebsiteRuleId(rule.id))
      : managedExisting;

    const applyWithBlock = await this.applyDiff(currentManaged, specs, false);
    if (applyWithBlock.ok) {
      const allowCount = specs.filter((s) => s.actionType === 'allow').length;
      const blockCount = specs.length - allowCount;
      this.lastStatus = {
        supported: true,
        redirectSupported: false,
        mode: 'dnr_block_fallback',
        activeBlockRules: blockCount,
        activeAllowRules: allowCount,
        lastSyncedAt: Date.now(),
        error:
          applyWithRedirect.error ??
          'Custom blocked page redirect unsupported; browser-native blocking active.',
      };
      return this.lastStatus;
    }

    this.lastStatus = {
      supported: true,
      redirectSupported: false,
      mode: 'unsupported',
      activeBlockRules: 0,
      activeAllowRules: 0,
      lastSyncedAt: Date.now(),
      error: applyWithBlock.error ?? applyWithRedirect.error,
    };
    return this.lastStatus;
  }

  private async applyDiff(
    existingManaged: NativeDnrRule[],
    desiredSpecs: CompiledDnrRuleSpec[],
    useRedirect: boolean
  ): Promise<{ ok: boolean; error?: string }> {
    const existingById = new Map<number, NativeDnrRule>();
    for (const rule of existingManaged) {
      existingById.set(rule.id, rule);
    }

    const desiredById = new Map<number, NativeDnrRule>();
    for (const spec of desiredSpecs) {
      desiredById.set(spec.id, buildNativeDnrRule(spec, useRedirect));
    }

    const removeRuleIds: number[] = [];
    const addRules: NativeDnrRule[] = [];

    for (const [id, existingRule] of existingById.entries()) {
      const desiredRule = desiredById.get(id);
      if (!desiredRule) {
        removeRuleIds.push(id);
      } else if (!rulesAreEquivalent(existingRule, desiredRule)) {
        removeRuleIds.push(id);
        addRules.push(desiredRule);
      }
    }

    for (const [id, desiredRule] of desiredById.entries()) {
      if (!existingById.has(id)) {
        addRules.push(desiredRule);
      }
    }

    if (removeRuleIds.length === 0 && addRules.length === 0) {
      return { ok: true };
    }

    return updateDynamicRulesSafe({ removeRuleIds, addRules });
  }
}

export const dnrRuleManager = new DnrRuleManager();
