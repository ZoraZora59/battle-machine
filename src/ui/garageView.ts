import {
  PARTS_BY_SLOT,
  STAT_BAR_META,
  cloneBlueprint,
  compareCombatStats,
  computeCombatStats,
  getPartUnlockCost,
  isPartUnlockedByContext,
  normalizeCombatStats,
  type CanvasRendererLike,
  type PaintScheme,
  type PartDef,
  type PartSlot,
  type PilotDef,
  type PrimaryWeaponDef,
  type SaveData,
  type SecondaryWeaponDef,
  type VehicleBlueprint,
} from '@shared/index';
import { bindImeSafeEnter } from './dialog';
import { UI_ICONS, escapeHtml, partSlotIcon } from './icons';

const SLOT_TABS: ReadonlyArray<{ slot: PartSlot; label: string }> = [
  { slot: 'hull', label: '车体' },
  { slot: 'chassis', label: '行走' },
  { slot: 'primary', label: '主炮' },
  { slot: 'secondary', label: '副装具' },
  { slot: 'paint', label: '涂装' },
  { slot: 'pilot', label: '驾驶员' },
];

export interface GarageCallbacks {
  onBack: () => void;
  onOpenEmblem: (blueprint: VehicleBlueprint) => void;
  onDeployPve: () => void;
  onSaveBlueprint: (blueprint: VehicleBlueprint) => SaveData;
  onDuplicateBlueprint: (id: string) => { bp: VehicleBlueprint | null; save: SaveData };
  onDeleteBlueprint: (id: string) => SaveData;
  onSelectBlueprint: (id: string) => SaveData;
  onUnlockPart: (partId: string) => { ok: boolean; save: SaveData };
  onToggleSandbox: (enabled: boolean) => SaveData;
  onToggleMute: () => void;
  onUiClick: () => void;
  onUiEquip: () => void;
  onUiUnlock: () => void;
}

function getEquippedId(bp: VehicleBlueprint, slot: PartSlot): string {
  switch (slot) {
    case 'hull':
      return bp.hullId;
    case 'chassis':
      return bp.chassisId;
    case 'primary':
      return bp.primaryId;
    case 'secondary':
      return bp.secondaryId;
    case 'paint':
      return bp.paintId;
    case 'pilot':
      return bp.pilotId;
  }
}

function applyPartToBlueprint(bp: VehicleBlueprint, part: PartDef): VehicleBlueprint {
  const next = cloneBlueprint(bp);
  switch (part.slot) {
    case 'hull':
      next.hullId = part.id;
      break;
    case 'chassis':
      next.chassisId = part.id;
      break;
    case 'primary':
      next.primaryId = part.id;
      break;
    case 'secondary':
      next.secondaryId = part.id;
      break;
    case 'paint':
      next.paintId = part.id;
      break;
    case 'pilot':
      next.pilotId = part.id;
      break;
  }
  return next;
}

function partMetricChips(part: PartDef): string {
  switch (part.slot) {
    case 'hull':
      return `<span>HP ${part.statMods.hp ?? 0}</span><span>ARM ${part.statMods.armor ?? 0}</span><span>WT ${part.weight}</span>`;
    case 'chassis':
      return `<span>SPD ${part.statMods.moveSpeed ?? 0}</span><span>JMP ${part.statMods.jumpPower ?? 0}</span>${part.profile.airJumps > 0 ? '<span>二段跳</span>' : ''}${part.profile.contactSawDps > 0 ? `<span>锯 ${part.profile.contactSawDps}</span>` : ''}`;
    case 'primary': {
      const p = (part as PrimaryWeaponDef).profile;
      return `<span>DMG ${p.damage}${p.burstCount > 1 ? `×${p.burstCount}` : ''}</span><span>MAG ${p.magSize}</span><span>ROF ${p.fireRate}</span>`;
    }
    case 'secondary': {
      const s = (part as SecondaryWeaponDef).profile;
      return `<span>DMG ${s.damage}</span><span>RNG ${s.range}</span>${s.flipForce >= 400 ? `<span>掀翻 ${s.flipForce}</span>` : ''}${s.sawDps > 0 ? `<span>DPS ${s.sawDps}</span>` : ''}`;
    }
    case 'paint':
      return '';
    case 'pilot':
      return `<span>${escapeHtml((part as PilotDef).trait)}</span>`;
  }
}

export class GarageView {
  readonly element: HTMLElement;
  private readonly renderer: CanvasRendererLike;
  private readonly callbacks: GarageCallbacks;

  private save: SaveData;
  private draft: VehicleBlueprint;
  private hoverBlueprint: VehicleBlueprint | null = null;
  private activeSlot: PartSlot = 'hull';
  private facing: 1 | -1 = 1;
  private fireDemoTimer = 0;
  private meleeDemoTimer = 0;
  private elapsedSec = 0;

  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly scrapEl: HTMLElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly sandboxInput: HTMLInputElement;
  private readonly bpSelect: HTMLSelectElement;
  private readonly bpNameInput: HTMLInputElement;
  private readonly deleteBtn: HTMLButtonElement;
  private readonly tabButtons: HTMLButtonElement[];
  private readonly tabPanel: HTMLElement;
  private readonly statsEl: HTMLElement;
  private readonly stageTagEl: HTMLElement;

  constructor(renderer: CanvasRendererLike, save: SaveData, callbacks: GarageCallbacks) {
    this.renderer = renderer;
    this.save = save;
    this.callbacks = callbacks;
    this.draft = cloneBlueprint(
      save.blueprints.find((b) => b.id === save.activeBlueprintId) ?? save.blueprints[0]!,
    );

    const root = document.createElement('div');
    root.className = 'screen-layer screen-shell';

    root.innerHTML = `
      <header class="top-bar">
        <button type="button" class="bm-btn bm-btn--sm" data-back>
          ${UI_ICONS.back()}
          <span>返回</span>
        </button>
        <h1 class="top-bar__title">战车车库</h1>
        <div class="top-bar__spacer"></div>
        <span class="bm-badge bm-badge--amber" aria-label="废料币">
          ${UI_ICONS.scrap()}
          <span data-scrap>${save.scrap}</span>
        </span>
        <label class="bm-switch-label" for="garage-sandbox-switch">
          <span>全解锁</span>
          <input id="garage-sandbox-switch" type="checkbox" switch ${save.sandboxAllUnlocked ? 'checked' : ''} />
        </label>
        <button type="button" class="bm-btn bm-btn--icon bm-btn--sm" data-mute aria-label="切换静音" aria-pressed="${save.muted}">
          ${save.muted ? UI_ICONS.volumeOff() : UI_ICONS.volumeOn()}
        </button>
        <button type="button" class="bm-btn bm-btn--amber bm-btn--sm" data-deploy>
          ${UI_ICONS.swords()}
          <span>出战</span>
        </button>
      </header>

      <main class="garage-layout">
        <section class="steel-panel garage-bpbar" aria-label="蓝图管理">
          <label for="bp-select" class="visually-hidden">选择蓝图</label>
          <select id="bp-select" class="bm-select"></select>
          <label for="bp-name" class="visually-hidden">蓝图名称</label>
          <input id="bp-name" class="bm-input" type="text" maxlength="16" autocomplete="off" spellcheck="false" />
          <button type="button" class="bm-btn bm-btn--sm" data-bp-dup>
            ${UI_ICONS.copy()}
            <span>新建/复制</span>
          </button>
          <button type="button" class="bm-btn bm-btn--olive bm-btn--sm" data-bp-save>
            ${UI_ICONS.save()}
            <span>保存</span>
          </button>
          <button type="button" class="bm-btn bm-btn--crimson bm-btn--sm" data-bp-del>
            ${UI_ICONS.trash()}
            <span>删除</span>
          </button>
        </section>

        <section class="steel-panel garage-stage" aria-label="实时战车预览">
          <div class="garage-canvas-wrap">
            <canvas data-preview-canvas aria-label="战车实时动态预览"></canvas>
            <span class="bm-badge bm-badge--amber garage-stage__tag" data-stage-tag></span>
          </div>
          <div class="garage-stage__actions">
            <div style="display:flex;gap:0.4rem;flex-wrap:wrap;">
              <button type="button" class="bm-btn bm-btn--orange bm-btn--sm" data-demo-fire>
                ${UI_ICONS.fire()}
                <span>试射</span>
              </button>
              <button type="button" class="bm-btn bm-btn--sm" data-demo-melee>
                ${UI_ICONS.bolt()}
                <span>近战</span>
              </button>
              <button type="button" class="bm-btn bm-btn--sm" data-demo-flip>
                ${UI_ICONS.flip()}
                <span>转向</span>
              </button>
            </div>
            <button type="button" class="bm-btn bm-btn--cyan bm-btn--sm" data-open-emblem>
              ${UI_ICONS.emblem()}
              <span>徽章</span>
            </button>
          </div>
        </section>

        <section class="steel-panel garage-stats" aria-label="性能属性" data-stats></section>

        <section class="steel-panel garage-catalog" aria-label="配件装配">
          <div class="bm-tablist" role="tablist" aria-label="战车部件槽位">
            ${SLOT_TABS.map(
              (t, idx) =>
                `<button type="button" role="tab" id="garage-tab-${t.slot}" class="bm-tab" data-slot="${t.slot}" aria-selected="${idx === 0 ? 'true' : 'false'}" tabindex="${idx === 0 ? '0' : '-1'}">${partSlotIcon(t.slot)}<span>${t.label}</span></button>`,
            ).join('')}
          </div>
          <div class="bm-tabpanel bm-scroll" role="tabpanel" id="garage-panel" aria-labelledby="garage-tab-hull">
            <div class="part-grid" data-part-grid></div>
          </div>
        </section>
      </main>
    `;

    this.element = root;
    this.canvas = root.querySelector('[data-preview-canvas]')!;
    this.ctx = this.canvas.getContext('2d');
    this.scrapEl = root.querySelector('[data-scrap]')!;
    this.muteBtn = root.querySelector('[data-mute]')!;
    this.sandboxInput = root.querySelector('#garage-sandbox-switch')!;
    this.bpSelect = root.querySelector('#bp-select')!;
    this.bpNameInput = root.querySelector('#bp-name')!;
    this.deleteBtn = root.querySelector('[data-bp-del]')!;
    this.tabButtons = Array.from(root.querySelectorAll('[role="tab"]'));
    this.tabPanel = root.querySelector('#garage-panel')!;
    this.statsEl = root.querySelector('[data-stats]')!;
    this.stageTagEl = root.querySelector('[data-stage-tag]')!;

    this.bindEvents();
    this.syncBlueprintBar();
    this.renderPartGrid();
    this.renderStats();
  }

  private bindEvents(): void {
    const root = this.element;

    root.querySelector('[data-back]')!.addEventListener('click', () => {
      this.callbacks.onUiClick();
      this.callbacks.onBack();
    });
    root.querySelector('[data-deploy]')!.addEventListener('click', () => {
      this.persistDraft();
      this.callbacks.onUiClick();
      this.callbacks.onDeployPve();
    });
    root.querySelector('[data-open-emblem]')!.addEventListener('click', () => {
      this.callbacks.onUiClick();
      this.callbacks.onOpenEmblem(cloneBlueprint(this.draft));
    });
    this.muteBtn.addEventListener('click', () => this.callbacks.onToggleMute());
    this.sandboxInput.addEventListener('change', () => {
      this.save = this.callbacks.onToggleSandbox(this.sandboxInput.checked);
      this.callbacks.onUiClick();
      this.renderPartGrid();
      this.renderStats();
    });

    this.bpSelect.addEventListener('change', () => {
      const id = this.bpSelect.value;
      this.save = this.callbacks.onSelectBlueprint(id);
      const chosen = this.save.blueprints.find((b) => b.id === id);
      if (chosen) {
        this.draft = cloneBlueprint(chosen);
      }
      this.hoverBlueprint = null;
      this.callbacks.onUiClick();
      this.syncBlueprintBar();
      this.renderPartGrid();
      this.renderStats();
    });

    bindImeSafeEnter(this.bpNameInput, () => {
      this.persistDraft();
      this.bpNameInput.blur();
    });

    this.bpNameInput.addEventListener('input', () => {
      this.draft.name = this.bpNameInput.value;
    });

    root.querySelector('[data-bp-dup]')!.addEventListener('click', () => {
      const result = this.callbacks.onDuplicateBlueprint(this.draft.id);
      this.save = result.save;
      if (result.bp) {
        this.draft = cloneBlueprint(result.bp);
      }
      this.callbacks.onUiClick();
      this.syncBlueprintBar();
      this.renderPartGrid();
      this.renderStats();
    });

    root.querySelector('[data-bp-save]')!.addEventListener('click', () => {
      this.persistDraft();
      this.callbacks.onUiEquip();
    });

    this.deleteBtn.addEventListener('click', () => {
      if (this.draft.isPreset) return;
      this.save = this.callbacks.onDeleteBlueprint(this.draft.id);
      const next =
        this.save.blueprints.find((b) => b.id === this.save.activeBlueprintId) ??
        this.save.blueprints[0];
      if (next) this.draft = cloneBlueprint(next);
      this.callbacks.onUiClick();
      this.syncBlueprintBar();
      this.renderPartGrid();
      this.renderStats();
    });

    root.querySelector('[data-demo-fire]')!.addEventListener('click', () => {
      this.fireDemoTimer = 0.65;
      this.callbacks.onUiClick();
    });
    root.querySelector('[data-demo-melee]')!.addEventListener('click', () => {
      this.meleeDemoTimer = 0.55;
      this.callbacks.onUiClick();
    });
    root.querySelector('[data-demo-flip]')!.addEventListener('click', () => {
      this.facing = this.facing === 1 ? -1 : 1;
      this.callbacks.onUiClick();
    });

    this.tabButtons.forEach((btn, idx) => {
      btn.addEventListener('click', () => {
        const slot = btn.dataset.slot as PartSlot;
        this.selectTab(slot);
      });
      btn.addEventListener('keydown', (e) => {
        let nextIdx = -1;
        if (e.key === 'ArrowRight') nextIdx = (idx + 1) % this.tabButtons.length;
        else if (e.key === 'ArrowLeft')
          nextIdx = (idx - 1 + this.tabButtons.length) % this.tabButtons.length;
        else if (e.key === 'Home') nextIdx = 0;
        else if (e.key === 'End') nextIdx = this.tabButtons.length - 1;
        if (nextIdx >= 0) {
          e.preventDefault();
          const target = this.tabButtons[nextIdx]!;
          target.focus();
          this.selectTab(target.dataset.slot as PartSlot);
        }
      });
    });
  }

  private persistDraft(): void {
    const cleanName = this.bpNameInput.value.trim() || this.draft.name || '未命名战车';
    if (this.draft.isPreset) {
      const res = this.callbacks.onDuplicateBlueprint(this.draft.id);
      this.save = res.save;
      if (res.bp) {
        this.draft = {
          ...cloneBlueprint(this.draft),
          id: res.bp.id,
          name: cleanName === this.draft.name ? `${cleanName} 改` : cleanName,
          isPreset: false,
        };
      }
    } else {
      this.draft.name = cleanName;
    }
    this.save = this.callbacks.onSaveBlueprint(cloneBlueprint(this.draft));
    this.syncBlueprintBar();
  }

  private selectTab(slot: PartSlot): void {
    this.activeSlot = slot;
    this.hoverBlueprint = null;
    for (const btn of this.tabButtons) {
      const active = btn.dataset.slot === slot;
      btn.setAttribute('aria-selected', String(active));
      btn.tabIndex = active ? 0 : -1;
      if (active) {
        btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    }
    this.tabPanel.setAttribute('aria-labelledby', `garage-tab-${slot}`);
    this.callbacks.onUiClick();
    this.renderPartGrid();
    this.renderStats();
  }

  updateSave(save: SaveData, muted: boolean): void {
    this.save = save;
    this.scrapEl.textContent = String(save.scrap);
    this.sandboxInput.checked = save.sandboxAllUnlocked;
    this.muteBtn.setAttribute('aria-pressed', String(muted));
    this.muteBtn.innerHTML = muted ? UI_ICONS.volumeOff() : UI_ICONS.volumeOn();
    const active = save.blueprints.find((b) => b.id === this.draft.id);
    if (active) {
      this.draft = cloneBlueprint(active);
    }
    this.syncBlueprintBar();
    this.renderPartGrid();
    this.renderStats();
  }

  private syncBlueprintBar(): void {
    this.scrapEl.textContent = String(this.save.scrap);
    this.bpSelect.innerHTML = this.save.blueprints
      .map(
        (bp) =>
          `<option value="${escapeHtml(bp.id)}" ${bp.id === this.draft.id ? 'selected' : ''}>${bp.isPreset ? '★ ' : ''}${escapeHtml(bp.name)}</option>`,
      )
      .join('');
    this.bpNameInput.value = this.draft.name;
    this.deleteBtn.disabled = Boolean(this.draft.isPreset);
    this.stageTagEl.textContent = `${this.draft.name}${this.draft.isPreset ? ' · 预置' : ''}`;
  }

  private isUnlocked(part: PartDef): boolean {
    return isPartUnlockedByContext(part, {
      unlockedPartIds: this.save.unlockedPartIds,
      clearedStageIds: this.save.clearedStageIds,
      pvpWins: this.save.pvpRecord.wins,
      sandboxAllUnlocked: this.save.sandboxAllUnlocked,
    });
  }

  private unlockLabel(part: PartDef): string {
    const cost = getPartUnlockCost(part);
    if (cost > 0) return `${cost}`;
    if (part.unlock.type === 'stage') {
      const stageNames: Record<string, string> = {
        ruins: '废墟',
        foundry: '熔炉',
        fortress: '要塞',
      };
      return `${stageNames[part.unlock.stageId] ?? part.unlock.stageId}`;
    }
    if (part.unlock.type === 'pvpWins') {
      return `PVP ${part.unlock.wins}胜`;
    }
    return '解锁';
  }

  private renderPartGrid(): void {
    const grid = this.element.querySelector('[data-part-grid]')!;
    const parts = PARTS_BY_SLOT[this.activeSlot];
    const equippedId = getEquippedId(this.draft, this.activeSlot);

    grid.innerHTML = '';
    for (const part of parts) {
      const unlocked = this.isUnlocked(part);
      const equipped = part.id === equippedId;
      const cost = getPartUnlockCost(part);
      const canBuy = !unlocked && cost > 0 && this.save.scrap >= cost;

      const card = document.createElement('button');
      card.type = 'button';
      card.className = `part-card${equipped ? ' part-card--equipped' : ''}${unlocked ? '' : ' part-card--locked'}`;
      card.setAttribute('aria-pressed', String(equipped));

      let swatchHtml = '';
      if (part.slot === 'paint') {
        const paint = part as PaintScheme;
        swatchHtml = `<div class="part-swatch"><span style="background:${paint.primaryColor}"></span><span style="background:${paint.secondaryColor}"></span><span style="background:${paint.accentColor}"></span></div>`;
      } else if (part.slot === 'pilot') {
        const pilot = part as PilotDef;
        swatchHtml = `<div class="part-swatch"><span style="background:${pilot.helmetColor}"></span><span style="background:${pilot.scarfColor}"></span><span style="background:${pilot.goggleColor}"></span></div>`;
      }

      const footerHtml = equipped
        ? `<span class="bm-badge bm-badge--amber" style="min-block-size:24px;padding:0.1rem 0.45rem;font-size:0.72rem;">已装</span>`
        : unlocked
          ? `<span style="font-size:0.72rem;color:var(--muted-steel);font-weight:800;">装备</span>`
          : `<span class="bm-badge ${canBuy ? 'bm-badge--amber' : 'bm-badge--crimson'}" style="min-block-size:24px;padding:0.1rem 0.45rem;font-size:0.72rem;">${UI_ICONS.lock()}${escapeHtml(this.unlockLabel(part))}</span>`;

      card.innerHTML = `
        <div class="part-card__top">
          <span class="part-card__name">${escapeHtml(part.name)}</span>
          <span class="part-card__tag">${escapeHtml(part.tag)}</span>
        </div>
        ${swatchHtml}
        <div class="part-card__metrics">${partMetricChips(part)}</div>
        <div class="part-card__footer">
          <span style="font-size:0.7rem;color:var(--muted-steel);font-family:var(--font-mono);">${escapeHtml(part.nameEn)}</span>
          ${footerHtml}
        </div>
      `;

      card.addEventListener('pointerenter', () => {
        this.hoverBlueprint = applyPartToBlueprint(this.draft, part);
        this.renderStats();
      });
      card.addEventListener('pointerleave', () => {
        this.hoverBlueprint = null;
        this.renderStats();
      });
      card.addEventListener('focus', () => {
        this.hoverBlueprint = applyPartToBlueprint(this.draft, part);
        this.renderStats();
      });
      card.addEventListener('blur', () => {
        this.hoverBlueprint = null;
        this.renderStats();
      });

      card.addEventListener('click', () => {
        if (!unlocked) {
          if (cost > 0) {
            const res = this.callbacks.onUnlockPart(part.id);
            this.save = res.save;
            if (res.ok) {
              this.callbacks.onUiUnlock();
              this.draft = applyPartToBlueprint(this.draft, part);
              if (!this.draft.isPreset) {
                this.save = this.callbacks.onSaveBlueprint(cloneBlueprint(this.draft));
              }
              this.syncBlueprintBar();
              this.renderPartGrid();
              this.renderStats();
            }
          }
          return;
        }
        this.draft = applyPartToBlueprint(this.draft, part);
        this.hoverBlueprint = null;
        if (this.draft.isPreset) {
          const dup = this.callbacks.onDuplicateBlueprint(this.draft.id);
          this.save = dup.save;
          if (dup.bp) {
            this.draft = {
              ...cloneBlueprint(this.draft),
              id: dup.bp.id,
              name: dup.bp.name,
              isPreset: false,
            };
          }
        }
        this.save = this.callbacks.onSaveBlueprint(cloneBlueprint(this.draft));
        this.callbacks.onUiEquip();
        this.syncBlueprintBar();
        this.renderPartGrid();
        this.renderStats();
      });

      grid.appendChild(card);
    }
  }

  private renderStats(): void {
    const baseStats = computeCombatStats(this.draft);
    const previewStats = this.hoverBlueprint ? computeCombatStats(this.hoverBlueprint) : baseStats;
    const baseNorm = normalizeCombatStats(baseStats);
    const previewNorm = normalizeCombatStats(previewStats);
    const delta = compareCombatStats(baseStats, previewStats);

    const rows = STAT_BAR_META.map((meta) => {
      const baseVal = baseNorm[meta.key];
      const nextVal = previewNorm[meta.key];
      const diff = delta[meta.key];
      const isGood = meta.higherIsBetter ? diff > 0 : diff < 0;
      const isBad = meta.higherIsBetter ? diff < 0 : diff > 0;
      const minWidth = Math.min(baseVal, nextVal);
      const diffWidth = Math.abs(nextVal - baseVal);
      const deltaBar =
        diff !== 0
          ? `<span class="stat-delta ${isGood ? 'stat-delta--up' : 'stat-delta--down'}" style="inset-inline-start:${minWidth}%;inline-size:${diffWidth}%"></span>`
          : '';
      const valText =
        diff === 0 ? `${baseVal}` : `${nextVal} (${diff > 0 ? `+${diff}` : diff})`;
      const valCls = isGood ? 'stat-val--up' : isBad ? 'stat-val--down' : '';

      return `
        <div class="stat-row">
          <span>${meta.label}</span>
          <div class="stat-track">
            <span class="stat-fill ${meta.key === 'weight' ? 'stat-fill--weight' : ''}" style="inline-size:${minWidth}%"></span>
            ${deltaBar}
          </div>
          <span class="stat-val ${valCls}">${valText}</span>
        </div>
      `;
    }).join('');

    this.statsEl.innerHTML = `
      ${rows}
      <div class="stat-nums">
        <span class="bm-badge">HP ${previewStats.hp}</span>
        <span class="bm-badge">ARM ${previewStats.armor}</span>
        <span class="bm-badge">DMG ${previewStats.primaryDamage}${previewStats.burstCount > 1 ? `×${previewStats.burstCount}` : ''}</span>
        <span class="bm-badge">SPD ${Math.round(previewStats.moveSpeed)}</span>
        <span class="bm-badge">WT ${previewStats.weight}</span>
      </div>
    `;
  }

  render(dtSec: number): void {
    this.elapsedSec += dtSec;
    if (this.fireDemoTimer > 0) this.fireDemoTimer = Math.max(0, this.fireDemoTimer - dtSec);
    if (this.meleeDemoTimer > 0) this.meleeDemoTimer = Math.max(0, this.meleeDemoTimer - dtSec);
    if (!this.ctx) return;

    const wrap = this.canvas.parentElement;
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(240, Math.round(rect.width));
    const h = Math.max(180, Math.round(rect.height));
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }

    const displayBp = this.hoverBlueprint ?? this.draft;
    this.ctx.save();
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.renderer.renderVehiclePreview(this.ctx, displayBp, w, h, {
      scale: Math.min(w / 320, h / 210) * 1.45,
      facing: this.facing,
      timeSec: this.elapsedSec,
      showGrid: true,
      showGroundShadow: true,
      showEmblem: true,
      highlightSlot: this.activeSlot,
      fireDemo: this.fireDemoTimer > 0,
      meleeDemo: this.meleeDemoTimer > 0,
      bgMode: 'hangar',
    });
    this.ctx.restore();
  }
}
