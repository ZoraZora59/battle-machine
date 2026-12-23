import {
  ACHIEVEMENTS,
  PVE_STAGES,
  getPilotLevelInfo,
  type SaveData,
} from '@shared/index';
import { closeModalDialog, openModalDialog, wireModalDialog } from './dialog';
import { UI_ICONS, escapeHtml, resolveMetaIcon } from './icons';

export type CareerTab = 'contracts' | 'achievements' | 'stats';

export interface CareerModalCallbacks {
  onClaimContract: (contractId: string) => void;
  onClaimAchievement: (achievementId: string) => void;
  onUiClick: () => void;
}

export interface AchievementToastItem {
  icon?: string;
  title: string;
  rewardScrap?: number;
  variant?: 'gold' | 'cyan' | 'amber';
}

export function showAchievementToast(
  container: HTMLElement,
  item: AchievementToastItem,
): void {
  const variant = item.variant ?? 'amber';
  const toast = document.createElement('div');
  toast.className = `bm-toast bm-toast--${variant}`;
  toast.setAttribute('role', 'status');
  toast.setAttribute('aria-live', 'polite');

  const iconHtml = item.icon ? resolveMetaIcon(item.icon, 18) : UI_ICONS.trophy();
  const rewardHtml =
    typeof item.rewardScrap === 'number' && item.rewardScrap > 0
      ? `<span class="bm-toast__reward">+${item.rewardScrap}⚙</span>`
      : '';

  toast.innerHTML = `
    <span class="bm-toast__icon">${iconHtml}</span>
    <span class="bm-toast__title">${escapeHtml(item.title)}</span>
    ${rewardHtml}
  `;

  container.appendChild(toast);

  window.setTimeout(() => {
    toast.classList.add('bm-toast--exit');
    window.setTimeout(() => {
      toast.remove();
    }, 320);
  }, 2800);
}

function formatSec(sec?: number): string {
  if (!sec || !Number.isFinite(sec)) return '--';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export class CareerModal {
  readonly dialog: HTMLDialogElement;
  private readonly bodyEl: HTMLElement;
  private readonly tabButtons: HTMLButtonElement[];
  private readonly rankChipEl: HTMLElement;
  private readonly callbacks: CareerModalCallbacks;

  private activeTab: CareerTab = 'contracts';
  private save: SaveData;

  constructor(initialSave: SaveData, callbacks: CareerModalCallbacks) {
    this.save = initialSave;
    this.callbacks = callbacks;

    const dialog = document.createElement('dialog');
    dialog.id = 'career-dialog';
    dialog.className = 'bm-dialog career-dialog';
    dialog.setAttribute('aria-labelledby', 'career-dialog-title');

    dialog.innerHTML = `
      <div class="dialog-inner career-inner">
        <div class="dialog-header career-header">
          <div style="display:flex;align-items:center;gap:0.65rem;min-inline-size:0;">
            <h2 id="career-dialog-title" class="dialog-title" tabindex="-1">战勋档案</h2>
            <span class="bm-badge career-rank-pill" data-career-rank></span>
          </div>
          <button type="button" class="bm-btn bm-btn--icon bm-btn--sm" data-career-close aria-label="关闭">
            ${UI_ICONS.close()}
          </button>
        </div>

        <div class="bm-tablist career-tabs" role="tablist" aria-label="战勋分页">
          <button type="button" role="tab" class="bm-tab" data-career-tab="contracts" aria-selected="true">
            ${UI_ICONS.target()}<span>战术悬赏</span><span class="tab-ping-dot" data-dot-contracts hidden></span>
          </button>
          <button type="button" role="tab" class="bm-tab" data-career-tab="achievements" aria-selected="false">
            ${UI_ICONS.medal()}<span>战勋奖章</span><span class="tab-ping-dot" data-dot-achievements hidden></span>
          </button>
          <button type="button" role="tab" class="bm-tab" data-career-tab="stats" aria-selected="false">
            ${UI_ICONS.trophy()}<span>生涯数据</span>
          </button>
        </div>

        <div class="career-body bm-scroll" data-career-body></div>
      </div>
    `;

    this.dialog = dialog;
    this.bodyEl = dialog.querySelector('[data-career-body]')!;
    this.rankChipEl = dialog.querySelector('[data-career-rank]')!;
    this.tabButtons = Array.from(dialog.querySelectorAll<HTMLButtonElement>('[data-career-tab]'));

    dialog.querySelector('[data-career-close]')!.addEventListener('click', () => {
      this.callbacks.onUiClick();
      this.close();
    });

    for (const btn of this.tabButtons) {
      btn.addEventListener('click', () => {
        const nextTab = btn.dataset.careerTab as CareerTab;
        if (nextTab === this.activeTab) return;
        this.activeTab = nextTab;
        this.callbacks.onUiClick();
        this.syncTabs();
        this.renderBody();
      });
    }

    wireModalDialog(dialog, {});
  }

  open(save: SaveData, tab?: CareerTab): void {
    this.save = save;
    if (tab) this.activeTab = tab;
    this.syncTabs();
    this.renderHeader();
    this.renderBody();
    openModalDialog(this.dialog);
  }

  updateSave(save: SaveData): void {
    this.save = save;
    if (!this.dialog.open) return;
    this.syncTabs();
    this.renderHeader();
    this.renderBody();
  }

  close(): void {
    void closeModalDialog(this.dialog, { suppressReturn: true });
  }

  private syncTabs(): void {
    const hasContracts = this.save.activeContracts.some((c) => c.completed && !c.claimed);
    const hasAch = this.save.unlockedAchievementIds.some(
      (id) => !this.save.claimedAchievementIds.includes(id),
    );
    const conDot = this.dialog.querySelector<HTMLElement>('[data-dot-contracts]');
    const achDot = this.dialog.querySelector<HTMLElement>('[data-dot-achievements]');
    if (conDot) conDot.hidden = !hasContracts;
    if (achDot) achDot.hidden = !hasAch;

    for (const btn of this.tabButtons) {
      const selected = btn.dataset.careerTab === this.activeTab;
      btn.setAttribute('aria-selected', String(selected));
      btn.tabIndex = selected ? 0 : -1;
    }
  }

  private renderHeader(): void {
    const info = getPilotLevelInfo(this.save.pilotXp);
    this.rankChipEl.style.borderColor = info.rank.color;
    this.rankChipEl.style.color = info.rank.color;
    this.rankChipEl.textContent = `Lv.${info.level} · ${info.rank.title}`;
  }

  private renderBody(): void {
    if (this.activeTab === 'contracts') {
      this.renderContracts();
    } else if (this.activeTab === 'achievements') {
      this.renderAchievements();
    } else {
      this.renderStats();
    }
  }

  private renderContracts(): void {
    const cards = this.save.activeContracts
      .map((c) => {
        const pct = c.target > 0 ? Math.min(100, (c.current / c.target) * 100) : 0;
        const canClaim = c.completed && !c.claimed;
        return `
          <div class="contract-card${canClaim ? ' contract-card--ready' : ''}">
            <div class="contract-card__icon">${resolveMetaIcon(c.icon, 22)}</div>
            <div class="contract-card__main">
              <div class="contract-card__head">
                <span class="contract-card__title">${escapeHtml(c.title)}</span>
                <span class="contract-card__target">${escapeHtml(c.chip)}</span>
              </div>
              <div class="career-bar">
                <span class="career-bar__fill${canClaim ? ' career-bar__fill--ready' : ''}" style="inline-size:${pct.toFixed(1)}%"></span>
              </div>
              <div class="contract-card__meta">
                <span class="career-num">${Math.min(c.current, c.target)}/${c.target}</span>
                <span class="bm-badge bm-badge--amber career-reward-chip">+${c.rewardScrap}⚙ · +${c.rewardXp}XP</span>
              </div>
            </div>
            <button
              type="button"
              class="bm-btn bm-btn--sm ${canClaim ? 'bm-btn--amber career-claim-btn' : ''}"
              data-claim-contract="${escapeHtml(c.id)}"
              ${canClaim ? '' : 'disabled'}
            >
              ${canClaim ? '领取' : `${Math.round(pct)}%`}
            </button>
          </div>
        `;
      })
      .join('');

    this.bodyEl.innerHTML = `<div class="contract-list">${cards}</div>`;

    this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-claim-contract]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.claimContract;
        if (!id) return;
        this.callbacks.onClaimContract(id);
      });
    });
  }

  private renderAchievements(): void {
    const unlockedSet = new Set(this.save.unlockedAchievementIds);
    const claimedSet = new Set(this.save.claimedAchievementIds);

    const html = ACHIEVEMENTS.map((ach) => {
      const unlocked = unlockedSet.has(ach.id);
      const claimed = claimedSet.has(ach.id);
      const canClaim = unlocked && !claimed;
      const cur = Math.min(ach.target, Math.max(0, Math.floor(ach.getProgress(this.save))));
      const pct = ach.target > 0 ? Math.min(100, (cur / ach.target) * 100) : 0;

      return `
        <div class="ach-card${canClaim ? ' ach-card--ready' : claimed ? ' ach-card--claimed' : unlocked ? '' : ' ach-card--locked'}">
          <div class="ach-card__top">
            <span class="ach-card__icon">${resolveMetaIcon(ach.icon, 18)}</span>
            <span class="ach-card__title">${escapeHtml(ach.title)}</span>
          </div>
          <div class="ach-card__chip">${escapeHtml(ach.chip)}</div>
          <div class="career-bar career-bar--sm">
            <span class="career-bar__fill${claimed ? ' career-bar__fill--done' : canClaim ? ' career-bar__fill--ready' : ''}" style="inline-size:${pct.toFixed(1)}%"></span>
          </div>
          <div class="ach-card__foot">
            <span class="career-num">${cur}/${ach.target}</span>
            ${
              canClaim
                ? `<button type="button" class="bm-btn bm-btn--amber bm-btn--sm ach-claim-btn" data-claim-ach="${escapeHtml(ach.id)}">+${ach.rewardScrap}⚙</button>`
                : claimed
                  ? `<span class="bm-badge bm-badge--olive ach-done-badge">${UI_ICONS.check()}</span>`
                  : `<span class="career-reward-mini">+${ach.rewardScrap}⚙</span>`
            }
          </div>
        </div>
      `;
    }).join('');

    this.bodyEl.innerHTML = `<div class="ach-grid">${html}</div>`;

    this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-claim-ach]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.claimAch;
        if (!id) return;
        this.callbacks.onClaimAchievement(id);
      });
    });
  }

  private renderStats(): void {
    const info = getPilotLevelInfo(this.save.pilotXp);
    const pct = Math.min(100, Math.max(0, info.progress * 100));
    const st = this.save.careerStats;
    const unlockedCount = this.save.unlockedAchievementIds.length;

    const kpis: Array<{ label: string; val: string; accent?: string }> = [
      { label: '战役通关', val: `${this.save.clearedStageIds.length}/${PVE_STAGES.length}` },
      { label: 'PVP 战绩', val: `${this.save.pvpRecord.wins}-${this.save.pvpRecord.losses}` },
      { label: '无尽最高', val: this.save.endlessBestWave > 0 ? `W${this.save.endlessBestWave}` : '--', accent: 'amber' },
      { label: '车轮战最佳', val: this.save.bossRushBestGrade ? `${this.save.bossRushBestGrade} · ${formatSec(this.save.bossRushBestTime)}` : '--', accent: 'cyan' },
      { label: '每日挑战', val: `${this.save.dailyCompletedDates.length}` },
      { label: '战勋解锁', val: `${unlockedCount}/${ACHIEVEMENTS.length}` },
      { label: '总击毁', val: String(st.totalKills) },
      { label: '首领击破', val: String(st.totalBossKills) },
      { label: '精英击毁', val: String(st.totalElitesKilled) },
      { label: '最高连击', val: String(st.maxComboEver) },
      { label: '完美弹反', val: String(st.totalPerfectParries) },
      { label: '总输出', val: String(st.totalDamageDealt) },
    ];

    this.bodyEl.innerHTML = `
      <div class="career-rank-card">
        <div class="career-rank-card__badge" style="border-color:${info.rank.color};color:${info.rank.color};">
          ${escapeHtml(info.rank.badge)}
        </div>
        <div class="career-rank-card__info">
          <div class="career-rank-card__head">
            <span class="career-rank-card__title" style="color:${info.rank.color};">${escapeHtml(info.rank.title)}</span>
            <span class="career-num">Lv.${info.level} · ${info.currentLevelXp}/${info.nextLevelXp} XP</span>
          </div>
          <div class="career-bar career-bar--lg">
            <span class="career-bar__fill" style="inline-size:${pct.toFixed(1)}%;background:${info.rank.color};"></span>
          </div>
        </div>
      </div>

      <div class="career-kpi-grid">
        ${kpis
          .map(
            (k) => `
          <div class="career-kpi">
            <span class="career-kpi__label">${escapeHtml(k.label)}</span>
            <span class="career-kpi__val${k.accent ? ` career-kpi__val--${k.accent}` : ''}">${escapeHtml(k.val)}</span>
          </div>`,
          )
          .join('')}
      </div>
    `;
  }
}
