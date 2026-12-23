import {
  MAX_PART_UPGRADE_LEVEL,
  MILESTONE_TIER1_LEVEL,
  MILESTONE_TIER2_LEVEL,
  PARTS_BY_SLOT,
  PVP_UPGRADE_POINT_BUDGET,
  STAT_BAR_META,
  cloneBlueprint,
  compareCombatStats,
  computeBuildSynergies,
  computeCombatStats,
  createZeroUpgrades,
  getBlueprintPartIdForSlot,
  getLockedPartsInBlueprint,
  getNextUpgradeCost,
  getPartSynergyTags,
  getPartUnlockCost,
  getPartUnlockHint,
  getPresetDefaultPvpUpgrades,
  getPveLevelsForBlueprint,
  getSynergyDef,
  getUpgradeTrack,
  isBlueprintUnlocked,
  isPartUnlockedByContext,
  isUpgradableSlot,
  normalizeCombatStats,
  resolvePveBlueprint,
  resolvePvpBlueprint,
  sanitizeUpgradeLevels,
  sumUpgradePoints,
  type AudioEventType,
  type CanvasRendererLike,
  type PaintScheme,
  type PartDef,
  type PartSlot,
  type PilotDef,
  type PrimaryWeaponDef,
  type PrimaryWeaponId,
  type SaveData,
  type SecondaryWeaponDef,
  type SecondaryWeaponId,
  type UpgradablePartId,
  type UpgradableSlot,
  type VehicleBlueprint,
  type VehicleUpgradeLevels,
} from '@shared/index';
import { bindImeSafeEnter } from './dialog';
import { UI_ICONS, escapeHtml, partSlotIcon, resolveMetaIcon } from './icons';

const SLOT_TABS: ReadonlyArray<{ slot: PartSlot; label: string }> = [
  { slot: 'hull', label: '车体' },
  { slot: 'chassis', label: '行走' },
  { slot: 'primary', label: '主炮' },
  { slot: 'secondary', label: '副装具' },
  { slot: 'paint', label: '涂装' },
  { slot: 'pilot', label: '驾驶员' },
];

const PRIMARY_AUDIO_MAP: Record<PrimaryWeaponId, AudioEventType> = {
  primary_howitzer: 'fire_shell',
  primary_twin_mg: 'fire_mg',
  primary_railgun: 'fire_rail',
  primary_mortar: 'fire_mortar',
  primary_plasma: 'fire_plasma',
  primary_shotgun: 'fire_shotgun',
  primary_missile: 'fire_missile',
};

const SECONDARY_AUDIO_MAP: Record<SecondaryWeaponId, AudioEventType> = {
  secondary_chainsaw: 'melee_saw',
  secondary_flipper: 'melee_flip',
  secondary_drill: 'melee_drill',
  secondary_flamer: 'melee_flame',
  secondary_hook: 'melee_hook',
  secondary_emp: 'melee_emp',
  secondary_turret: 'turret_deploy',
};

export interface GarageCallbacks {
  onBack: () => void;
  onOpenEmblem: (blueprint: VehicleBlueprint) => void;
  onTestRange?: (draft: VehicleBlueprint, effective: VehicleBlueprint) => void;
  onDeploy: () => void;
  onSaveBlueprint: (blueprint: VehicleBlueprint) => SaveData;
  onDuplicateBlueprint: (id: string) => { bp: VehicleBlueprint | null; save: SaveData };
  onDeleteBlueprint: (id: string) => SaveData;
  onSelectBlueprint: (id: string) => SaveData;
  onUnlockPart: (partId: string) => { ok: boolean; save: SaveData };
  onUpgradePart: (partId: UpgradablePartId) => { ok: boolean; newLevel: number; save: SaveData };
  onSetPartLevelSandbox: (partId: UpgradablePartId, level: number) => SaveData;
  onUpdatePvpUpgrades: (
    blueprintId: string,
    upgrades: VehicleUpgradeLevels,
  ) => { bp: VehicleBlueprint; save: SaveData };
  onToggleSandbox: (enabled: boolean) => SaveData;
  onToggleMute: () => void;
  onPlaySfx: (type: AudioEventType) => void;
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
      return `<span>DMG ${s.damage}</span><span>RNG ${s.range}</span>${s.flipForce >= 400 ? `<span>掀翻 ${s.flipForce}</span>` : ''}${s.sawDps > 0 ? `<span>DPS ${s.sawDps}</span>` : ''}${s.burnDps > 0 ? `<span>灼 ${s.burnDps}</span>` : ''}${s.meleeKind === 'emp' ? '<span>消弹/麻痹</span>' : ''}${s.meleeKind === 'turret' ? '<span>自动哨戒</span>' : ''}`;
    }
    case 'paint':
      return '';
    case 'pilot': {
      const pilot = part as PilotDef;
      const mods = pilot.statMods;
      const chips: string[] = [`<span>${escapeHtml(pilot.trait)}</span>`];
      if (mods.hp) chips.push(`<span>HP +${mods.hp}</span>`);
      if (mods.armor) chips.push(`<span>ARM +${mods.armor}</span>`);
      if (mods.ammoRegenMs) chips.push(`<span>装填 ${mods.ammoRegenMs}ms</span>`);
      if (mods.moveSpeed) chips.push(`<span>SPD +${mods.moveSpeed}</span>`);
      if (mods.meleeDamage) chips.push(`<span>近战 +${mods.meleeDamage}</span>`);
      return chips.join('');
    }
  }
}

export class GarageView {
  readonly element: HTMLElement;
  private readonly renderer: CanvasRendererLike;
  private readonly callbacks: GarageCallbacks;

  private save: SaveData;
  private draft: VehicleBlueprint;
  private originalPresetName = '';
  private garageMode: 'pve' | 'pvp' = 'pve';
  private hoverBlueprint: VehicleBlueprint | null = null;
  private hoverUpgradePreview: VehicleUpgradeLevels | null = null;
  private activeSlot: PartSlot = 'hull';
  private facing: 1 | -1 = 1;
  private fireDemoTimer = 0;
  private meleeDemoTimer = 0;
  private highlightSlotTimer = 0;
  private highlightSlotTarget: PartSlot = 'hull';
  private emblemBtnHovered = false;
  private aimCursor: { x: number; y: number } | null = null;
  private elapsedSec = 0;
  private saveFlashTimer: number | null = null;

  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly scrapEl: HTMLElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly sandboxInput: HTMLInputElement;
  private readonly bpSelect: HTMLSelectElement;
  private readonly bpNameInput: HTMLInputElement;
  private readonly saveBtn: HTMLButtonElement;
  private readonly deleteBtn: HTMLButtonElement;
  private readonly tabButtons: HTMLButtonElement[];
  private readonly upgradeDeckEl: HTMLElement;
  private readonly modeButtons: HTMLButtonElement[];
  private readonly pvpBudgetWrapEl: HTMLElement;
  private readonly pvpBudgetTextEl: HTMLElement;
  private readonly pvpResetBtn: HTMLButtonElement;
  private readonly tabPanel: HTMLElement;
  private readonly statsEl: HTMLElement;
  private readonly synergyBarEl: HTMLElement;
  private readonly stageTagEl: HTMLElement;
  private readonly deployBtnLabelEl: HTMLElement;

  constructor(renderer: CanvasRendererLike, save: SaveData, callbacks: GarageCallbacks) {
    this.renderer = renderer;
    this.save = save;
    this.callbacks = callbacks;
    this.draft = cloneBlueprint(
      save.blueprints.find((b) => b.id === save.activeBlueprintId) ?? save.blueprints[0]!,
    );
    this.originalPresetName = this.draft.isPreset ? this.draft.name : '';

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
          <span data-deploy-label>出战</span>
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
          <div class="garage-mode-spacer"></div>
          <div class="garage-mode-switch" role="group" aria-label="配装模式">
            <button type="button" class="bm-btn bm-btn--sm" data-garage-mode="pve" aria-pressed="true">PVE 成长</button>
            <button type="button" class="bm-btn bm-btn--sm bm-btn--cyan" data-garage-mode="pvp" aria-pressed="false">PVP 10点DIY</button>
          </div>
          <div class="pvp-budget-bar" data-pvp-budget-wrap hidden>
            <span class="bm-badge bm-badge--cyan pvp-budget-chip" data-pvp-budget></span>
            <button type="button" class="bm-btn bm-btn--sm" data-pvp-reset>重置</button>
          </div>
        </section>

        <section class="steel-panel garage-stage" aria-label="实时战车预览">
          <div class="synergy-strip" data-synergy-bar aria-label="激活羁绊"></div>
          <div class="garage-canvas-wrap">
            <canvas data-preview-canvas aria-label="战车实时动态预览"></canvas>
            <span class="bm-badge bm-badge--amber garage-stage__tag" data-stage-tag></span>
          </div>
          <div class="garage-stage__actions">
            <div style="display:flex;gap:0.35rem;flex-wrap:wrap;">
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
              <button type="button" class="bm-btn bm-btn--sm" data-random-build>
                ${UI_ICONS.dice()}
                <span>随机配装</span>
              </button>
            </div>
            <div style="display:flex;gap:0.35rem;flex-wrap:wrap;">
              <button type="button" class="bm-btn bm-btn--olive bm-btn--sm" data-test-range>
                ${UI_ICONS.target()}
                <span>试驾靶场</span>
              </button>
              <button type="button" class="bm-btn bm-btn--cyan bm-btn--sm" data-open-emblem>
                ${UI_ICONS.emblem()}
                <span>徽章</span>
              </button>
            </div>
          </div>
        </section>

        <section class="steel-panel garage-stats" aria-label="性能属性" data-stats></section>

        <section class="steel-panel garage-catalog" aria-label="配件装配">
          <div class="bm-tablist" role="tablist" aria-label="战车部件槽位">
            ${SLOT_TABS.map(
              (t, idx) =>
                `<button type="button" role="tab" id="garage-tab-${t.slot}" class="bm-tab" data-slot="${t.slot}" aria-selected="${idx === 0 ? 'true' : 'false'}" tabindex="${idx === 0 ? '0' : '-1'}">${partSlotIcon(t.slot)}<span>${t.label}</span><span class="tab-lv-badge" data-tab-lv="${t.slot}" hidden></span></button>`,
            ).join('')}
          </div>
          <div class="upgrade-deck" data-upgrade-deck></div>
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
    this.saveBtn = root.querySelector('[data-bp-save]')!;
    this.deleteBtn = root.querySelector('[data-bp-del]')!;
    this.tabButtons = Array.from(root.querySelectorAll('[role="tab"]'));
    this.upgradeDeckEl = root.querySelector('[data-upgrade-deck]')!;
    this.modeButtons = Array.from(root.querySelectorAll('[data-garage-mode]'));
    this.pvpBudgetWrapEl = root.querySelector('[data-pvp-budget-wrap]')!;
    this.pvpBudgetTextEl = root.querySelector('[data-pvp-budget]')!;
    this.pvpResetBtn = root.querySelector('[data-pvp-reset]')!;
    this.tabPanel = root.querySelector('#garage-panel')!;
    this.statsEl = root.querySelector('[data-stats]')!;
    this.synergyBarEl = root.querySelector('[data-synergy-bar]')!;
    this.stageTagEl = root.querySelector('[data-stage-tag]')!;
    this.deployBtnLabelEl = root.querySelector('[data-deploy-label]')!;

    this.bindEvents();
    this.syncModeControls();
    this.syncBlueprintBar();
    this.syncTabLevelBadges();
    this.renderUpgradeDeck();
    this.renderPartGrid();
    this.renderStats();
    this.renderSynergies();
  }

  private bindEvents(): void {
    const root = this.element;

    root.querySelector('[data-back]')!.addEventListener('click', () => {
      this.callbacks.onUiClick();
      this.callbacks.onBack();
    });
    root.querySelector('[data-deploy]')!.addEventListener('click', () => {
      this.persistDraft(false);
      this.callbacks.onUiClick();
      this.callbacks.onDeploy();
    });
    const emblemBtn = root.querySelector('[data-open-emblem]')!;
    emblemBtn.addEventListener('click', () => {
      this.callbacks.onUiClick();
      this.callbacks.onOpenEmblem(cloneBlueprint(this.draft));
    });
    emblemBtn.addEventListener('pointerenter', () => {
      this.emblemBtnHovered = true;
    });
    emblemBtn.addEventListener('pointerleave', () => {
      this.emblemBtnHovered = false;
    });
    emblemBtn.addEventListener('focus', () => {
      this.emblemBtnHovered = true;
    });
    emblemBtn.addEventListener('blur', () => {
      this.emblemBtnHovered = false;
    });
    this.muteBtn.addEventListener('click', () => this.callbacks.onToggleMute());
    this.sandboxInput.addEventListener('change', () => {
      this.save = this.callbacks.onToggleSandbox(this.sandboxInput.checked);
      this.callbacks.onUiClick();
      this.syncBlueprintBar();
      this.syncTabLevelBadges();
      this.renderUpgradeDeck();
      this.renderPartGrid();
      this.renderStats();
    });

    for (const btn of this.modeButtons) {
      btn.addEventListener('click', () => {
        const nextMode = btn.dataset.garageMode as 'pve' | 'pvp';
        if (nextMode === this.garageMode) return;
        this.callbacks.onUiClick();
        this.setMode(nextMode);
      });
    }

    this.pvpResetBtn.addEventListener('click', () => {
      if (this.garageMode !== 'pvp') return;
      const zeros = createZeroUpgrades();
      const res = this.callbacks.onUpdatePvpUpgrades(this.draft.id, zeros);
      this.save = res.save;
      this.draft = cloneBlueprint(res.bp);
      this.originalPresetName = this.draft.isPreset ? this.draft.name : '';
      this.hoverUpgradePreview = null;
      this.callbacks.onUiClick();
      this.refreshAllUpgradeUi();
    });

    this.bpSelect.addEventListener('change', () => {
      const id = this.bpSelect.value;
      this.save = this.callbacks.onSelectBlueprint(id);
      const chosen = this.save.blueprints.find((b) => b.id === id);
      if (chosen) {
        this.draft = cloneBlueprint(chosen);
        this.originalPresetName = this.draft.isPreset ? this.draft.name : '';
      }
      this.hoverBlueprint = null;
      this.hoverUpgradePreview = null;
      this.callbacks.onUiClick();
      this.refreshAllUpgradeUi();
    });

    bindImeSafeEnter(this.bpNameInput, () => {
      this.persistDraft(true);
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
        this.originalPresetName = '';
      }
      this.callbacks.onUiClick();
      this.refreshAllUpgradeUi();
    });

    this.saveBtn.addEventListener('click', () => {
      this.persistDraft(true);
      this.callbacks.onUiEquip();
    });

    this.deleteBtn.addEventListener('click', () => {
      if (this.draft.isPreset) return;
      this.save = this.callbacks.onDeleteBlueprint(this.draft.id);
      const next =
        this.save.blueprints.find((b) => b.id === this.save.activeBlueprintId) ??
        this.save.blueprints[0];
      if (next) {
        this.draft = cloneBlueprint(next);
        this.originalPresetName = this.draft.isPreset ? this.draft.name : '';
      }
      this.callbacks.onUiClick();
      this.refreshAllUpgradeUi();
    });

    root.querySelector('[data-demo-fire]')!.addEventListener('click', () => {
      this.triggerFireDemo();
    });
    root.querySelector('[data-demo-melee]')!.addEventListener('click', () => {
      this.triggerMeleeDemo();
    });
    root.querySelector('[data-demo-flip]')!.addEventListener('click', () => {
      this.facing = this.facing === 1 ? -1 : 1;
      this.callbacks.onUiClick();
    });
    root.querySelector('[data-random-build]')!.addEventListener('click', () => {
      this.randomizeBuild();
    });
    root.querySelector('[data-test-range]')!.addEventListener('click', () => {
      this.callbacks.onUiClick();
      const draftCopy = cloneBlueprint(this.draft);
      const effective = this.getEffectiveBlueprint(draftCopy);
      this.callbacks.onTestRange?.(draftCopy, effective);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      this.aimCursor = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    });
    this.canvas.addEventListener('pointerleave', () => {
      this.aimCursor = null;
    });
    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button === 0) this.triggerFireDemo();
      else if (e.button === 2) {
        e.preventDefault();
        this.triggerMeleeDemo();
      }
    });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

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

  private triggerFireDemo(): void {
    this.fireDemoTimer = 0.65;
    const bp = this.hoverBlueprint ?? this.draft;
    this.callbacks.onPlaySfx(PRIMARY_AUDIO_MAP[bp.primaryId]);
  }

  private triggerMeleeDemo(): void {
    this.meleeDemoTimer = 0.55;
    const bp = this.hoverBlueprint ?? this.draft;
    this.callbacks.onPlaySfx(SECONDARY_AUDIO_MAP[bp.secondaryId]);
  }

  private flashSaveFeedback(): void {
    if (this.saveFlashTimer !== null) window.clearTimeout(this.saveFlashTimer);
    this.saveBtn.innerHTML = `${UI_ICONS.check()}<span>已保存</span>`;
    this.saveFlashTimer = window.setTimeout(() => {
      this.saveFlashTimer = null;
      this.saveBtn.innerHTML = `${UI_ICONS.save()}<span>保存</span>`;
    }, 1300);
  }

  private cloneDraftFromPreset(cleanName: string): void {
    const res = this.callbacks.onDuplicateBlueprint(this.draft.id);
    this.save = res.save;
    if (res.bp) {
      const renamed =
        cleanName && cleanName !== this.originalPresetName ? cleanName : res.bp.name;
      this.draft = {
        ...cloneBlueprint(this.draft),
        id: res.bp.id,
        name: renamed,
        isPreset: false,
      };
      this.originalPresetName = '';
    }
  }

  private persistDraft(showFlash: boolean): void {
    const cleanName = this.bpNameInput.value.trim() || this.draft.name || '未命名战车';
    if (this.draft.isPreset) {
      this.cloneDraftFromPreset(cleanName);
    } else {
      this.draft.name = cleanName;
    }
    this.save = this.callbacks.onSaveBlueprint(cloneBlueprint(this.draft));
    this.syncBlueprintBar();
    if (showFlash) this.flashSaveFeedback();
  }

  private triggerSlotHighlight(slot: PartSlot, durationSec = 0.55): void {
    this.highlightSlotTarget = slot;
    this.highlightSlotTimer = durationSec;
  }

  private selectTab(slot: PartSlot): void {
    this.activeSlot = slot;
    this.hoverBlueprint = null;
    this.hoverUpgradePreview = null;
    this.triggerSlotHighlight(slot, 0.55);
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
    this.syncTabLevelBadges();
    this.renderUpgradeDeck();
    this.renderPartGrid();
    this.renderStats();
    this.renderSynergies();
  }

  private getCurrentPvpLevels(bp: VehicleBlueprint = this.draft): VehicleUpgradeLevels {
    return bp.pvpUpgrades
      ? sanitizeUpgradeLevels(bp.pvpUpgrades)
      : getPresetDefaultPvpUpgrades(bp);
  }

  private getEffectiveBlueprint(
    bp: VehicleBlueprint,
    overrideLevels?: VehicleUpgradeLevels | null,
  ): VehicleBlueprint {
    const resolved =
      this.garageMode === 'pve'
        ? resolvePveBlueprint(bp, this.save.partUpgrades)
        : resolvePvpBlueprint(bp);
    if (overrideLevels) {
      resolved.upgrades = sanitizeUpgradeLevels(overrideLevels);
    }
    return resolved;
  }

  private syncModeControls(): void {
    for (const btn of this.modeButtons) {
      const active = btn.dataset.garageMode === this.garageMode;
      btn.setAttribute('aria-pressed', String(active));
    }
    const isPvp = this.garageMode === 'pvp';
    this.pvpBudgetWrapEl.hidden = !isPvp;
    if (isPvp) {
      const used = sumUpgradePoints(this.getCurrentPvpLevels());
      this.pvpBudgetTextEl.innerHTML = `${UI_ICONS.bolt()}<span>${used}/${PVP_UPGRADE_POINT_BUDGET}</span>`;
      this.pvpResetBtn.disabled = used <= 0;
    }
  }

  private syncTabLevelBadges(): void {
    const levels =
      this.garageMode === 'pve'
        ? getPveLevelsForBlueprint(this.draft, this.save.partUpgrades)
        : this.getCurrentPvpLevels();
    for (const btn of this.tabButtons) {
      const slot = btn.dataset.slot as PartSlot;
      const badge = btn.querySelector<HTMLElement>(`[data-tab-lv="${slot}"]`);
      if (!badge) continue;
      if (!isUpgradableSlot(slot)) {
        badge.hidden = true;
        continue;
      }
      const lv = levels[slot];
      const partId = getBlueprintPartIdForSlot(this.draft, slot);
      const nextCost = getNextUpgradeCost(lv);
      const canAfford =
        this.garageMode === 'pve' &&
        !this.save.sandboxAllUnlocked &&
        nextCost !== null &&
        this.save.scrap >= nextCost &&
        this.isUnlocked(PARTS_BY_SLOT[slot].find((p) => p.id === partId)!);

      badge.hidden = false;
      badge.className = `tab-lv-badge${
        lv >= MILESTONE_TIER2_LEVEL
          ? ' tab-lv-badge--t2'
          : lv >= MILESTONE_TIER1_LEVEL
            ? ' tab-lv-badge--t1'
            : lv > 0
              ? ' tab-lv-badge--on'
              : ''
      }`;
      badge.innerHTML = `${lv > 0 ? `Lv.${lv}` : 'Lv.0'}${canAfford ? '<span class="tab-lv-dot" aria-hidden="true"></span>' : ''}`;
    }
  }

  private celebrateLevelChange(slot: UpgradableSlot, prevLv: number, nextLv: number): void {
    const crossedTier =
      (prevLv < MILESTONE_TIER1_LEVEL && nextLv >= MILESTONE_TIER1_LEVEL) ||
      (prevLv < MILESTONE_TIER2_LEVEL && nextLv >= MILESTONE_TIER2_LEVEL);
    if (crossedTier) {
      this.callbacks.onUiUnlock();
      if (slot === 'primary') this.triggerFireDemo();
      else if (slot === 'secondary') this.triggerMeleeDemo();
      this.triggerSlotHighlight(slot, 0.9);
    } else {
      this.callbacks.onUiEquip();
      this.triggerSlotHighlight(slot, 0.45);
    }
  }

  private refreshAllUpgradeUi(): void {
    this.syncModeControls();
    this.syncBlueprintBar();
    this.syncTabLevelBadges();
    this.renderUpgradeDeck();
    this.renderPartGrid();
    this.renderStats();
    this.renderSynergies();
  }

  getDraft(): VehicleBlueprint {
    return cloneBlueprint(this.draft);
  }

  restoreDraft(bp: VehicleBlueprint): void {
    this.draft = cloneBlueprint(bp);
    this.originalPresetName = this.draft.isPreset ? this.draft.name : '';
    this.hoverBlueprint = null;
    this.hoverUpgradePreview = null;
    this.refreshAllUpgradeUi();
  }

  private randomizeBuild(): void {
    const pickRandom = <T extends PartDef>(slot: PartSlot, fallback: T): T => {
      const pool = PARTS_BY_SLOT[slot].filter((p) => this.isUnlocked(p)) as T[];
      if (pool.length === 0) return fallback;
      return pool[Math.floor(Math.random() * pool.length)]!;
    };
    let next = cloneBlueprint(this.draft);
    next = applyPartToBlueprint(next, pickRandom('hull', PARTS_BY_SLOT.hull[0]!));
    next = applyPartToBlueprint(next, pickRandom('chassis', PARTS_BY_SLOT.chassis[0]!));
    next = applyPartToBlueprint(next, pickRandom('primary', PARTS_BY_SLOT.primary[0]!));
    next = applyPartToBlueprint(next, pickRandom('secondary', PARTS_BY_SLOT.secondary[0]!));
    next = applyPartToBlueprint(next, pickRandom('paint', PARTS_BY_SLOT.paint[0]!));
    next = applyPartToBlueprint(next, pickRandom('pilot', PARTS_BY_SLOT.pilot[0]!));
    this.draft = next;
    this.hoverBlueprint = null;
    this.hoverUpgradePreview = null;
    if (this.draft.isPreset) {
      this.cloneDraftFromPreset(this.bpNameInput.value.trim() || this.draft.name);
    }
    this.save = this.callbacks.onSaveBlueprint(cloneBlueprint(this.draft));
    this.callbacks.onUiEquip();
    this.triggerFireDemo();
    this.refreshAllUpgradeUi();
  }

  private renderSynergies(): void {
    const baseReport = computeBuildSynergies(this.draft);
    const previewBp = this.hoverBlueprint ?? this.draft;
    const previewReport = computeBuildSynergies(previewBp);
    const baseMap = new Map(baseReport.all.map((s) => [s.id, s]));

    const visible = previewReport.all.filter((s) => {
      const base = baseMap.get(s.id);
      return s.count > 0 || (base && base.count > 0);
    });

    if (visible.length === 0) {
      this.synergyBarEl.innerHTML = `<span class="synergy-empty">无羁绊</span>`;
      return;
    }

    this.synergyBarEl.innerHTML = visible
      .map((s) => {
        const base = baseMap.get(s.id);
        const baseTier = base?.tier ?? 0;
        const baseCount = base?.count ?? 0;
        const gained = s.tier > baseTier || (s.count > baseCount && s.tier > 0);
        const dropped = s.tier < baseTier;
        const tierCls =
          s.tier === 2 ? ' synergy-chip--t2' : s.tier === 1 ? ' synergy-chip--t1' : ' synergy-chip--dim';
        const diffCls = gained ? ' synergy-chip--gain' : dropped ? ' synergy-chip--drop' : '';
        const countLabel = `${s.count}/${s.tier >= 1 ? 3 : 2}`;
        const tooltip = s.tier > 0 ? s.activeChip : `2件: ${s.tier1Chip}`;
        return `
          <span
            class="synergy-chip${tierCls}${diffCls}"
            style="--syn-color:${s.color};"
            title="${escapeHtml(tooltip)}"
          >
            ${resolveMetaIcon(s.icon, 13)}
            <span class="synergy-chip__name">${escapeHtml(s.name)}</span>
            <span class="synergy-chip__cnt">${countLabel}</span>
            ${s.tier > 0 ? `<span class="synergy-chip__eff">${escapeHtml(s.activeChip)}</span>` : ''}
          </span>
        `;
      })
      .join('');
  }

  private renderUpgradeDeck(): void {
    if (!isUpgradableSlot(this.activeSlot)) {
      this.upgradeDeckEl.hidden = true;
      return;
    }
    this.upgradeDeckEl.hidden = false;

    const slot = this.activeSlot;
    const partId = getBlueprintPartIdForSlot(this.draft, slot);
    const partDef = PARTS_BY_SLOT[slot].find((p) => p.id === partId);
    const track = getUpgradeTrack(partId);
    const isPvp = this.garageMode === 'pvp';
    const levels = isPvp
      ? this.getCurrentPvpLevels()
      : getPveLevelsForBlueprint(this.draft, this.save.partUpgrades);
    const currentLv = levels[slot];
    const usedPoints = sumUpgradePoints(levels);
    const previewLv = this.hoverUpgradePreview ? this.hoverUpgradePreview[slot] : currentLv;
    const unlocked = partDef ? this.isUnlocked(partDef) : true;
    const nextCost = getNextUpgradeCost(currentLv);

    const pipsHtml = Array.from({ length: MAX_PART_UPGRADE_LEVEL }, (_, idx) => {
      const pipNum = idx + 1;
      const isMilestone = pipNum === MILESTONE_TIER1_LEVEL || pipNum === MILESTONE_TIER2_LEVEL;
      const filled = pipNum <= currentLv;
      const isPreviewAdd = !filled && pipNum <= previewLv;
      const isPreviewDrop = filled && pipNum > previewLv;
      const tierCls =
        filled && currentLv >= MILESTONE_TIER2_LEVEL
          ? ' upgrade-pip--t2'
          : filled && currentLv >= MILESTONE_TIER1_LEVEL
            ? ' upgrade-pip--t1'
            : filled
              ? ' upgrade-pip--on'
              : '';
      return `<span class="upgrade-pip${isMilestone ? ' upgrade-pip--milestone' : ''}${tierCls}${isPreviewAdd ? ' upgrade-pip--preview-up' : ''}${isPreviewDrop ? ' upgrade-pip--preview-down' : ''}" aria-hidden="true">${isMilestone ? '◆' : ''}</span>`;
    }).join('');

    let controlsHtml = '';
    if (isPvp) {
      const canDec = currentLv > 0;
      const canInc = currentLv < MAX_PART_UPGRADE_LEVEL && usedPoints < PVP_UPGRADE_POINT_BUDGET;
      controlsHtml = `
        <div class="upgrade-stepper" role="group" aria-label="PVP 加点">
          <button type="button" class="bm-btn bm-btn--sm upgrade-step-btn" data-pvp-dec ${canDec ? '' : 'disabled'} aria-label="减1点">−</button>
          <span class="upgrade-step-val">Lv.${currentLv}</span>
          <button type="button" class="bm-btn bm-btn--cyan bm-btn--sm upgrade-step-btn" data-pvp-inc ${canInc ? '' : 'disabled'} aria-label="加1点">+</button>
        </div>
      `;
    } else {
      const sandboxControls = this.save.sandboxAllUnlocked
        ? `<div class="upgrade-stepper" role="group" aria-label="沙盒调级">
            <button type="button" class="bm-btn bm-btn--sm upgrade-step-btn" data-sb-dec ${currentLv <= 0 ? 'disabled' : ''} aria-label="降1级">−</button>
            <button type="button" class="bm-btn bm-btn--sm upgrade-step-btn" data-sb-inc ${currentLv >= MAX_PART_UPGRADE_LEVEL ? 'disabled' : ''} aria-label="升1级">+</button>
          </div>`
        : '';

      if (!unlocked) {
        controlsHtml = `<span class="bm-badge bm-badge--crimson">${UI_ICONS.lock()}<span>锁定</span></span>${sandboxControls}`;
      } else if (nextCost === null) {
        controlsHtml = `<span class="bm-badge bm-badge--cyan">MAX</span>${sandboxControls}`;
      } else {
        const canBuy = this.save.scrap >= nextCost;
        controlsHtml = `
          <button type="button" class="bm-btn bm-btn--amber bm-btn--sm" data-upgrade-btn ${canBuy ? '' : 'disabled'}>
            <span>强化 +1</span>
            <span class="upgrade-cost">${UI_ICONS.scrap()}${nextCost}</span>
          </button>
          ${sandboxControls}
        `;
      }
    }

    const lvBadgeCls =
      currentLv >= MILESTONE_TIER2_LEVEL
        ? 'bm-badge--cyan'
        : currentLv >= MILESTONE_TIER1_LEVEL
          ? 'bm-badge--amber'
          : '';
    const m1On = currentLv >= MILESTONE_TIER1_LEVEL;
    const m2On = currentLv >= MILESTONE_TIER2_LEVEL;

    this.upgradeDeckEl.innerHTML = `
      <div class="upgrade-deck__top">
        <div class="upgrade-deck__meta">
          <span class="upgrade-deck__name">${escapeHtml(partDef?.name ?? partId)}</span>
          <span class="bm-badge ${lvBadgeCls} upgrade-deck__lv">Lv.${currentLv}/${MAX_PART_UPGRADE_LEVEL}</span>
          <span class="upgrade-deck__rate">${escapeHtml(track.perLevelChip)}</span>
        </div>
        <div class="upgrade-pips" aria-label="等级进度 ${currentLv} / ${MAX_PART_UPGRADE_LEVEL}">${pipsHtml}</div>
        <div class="upgrade-deck__actions">${controlsHtml}</div>
      </div>
      <div class="milestone-strip">
        <span class="milestone-pill${m1On ? ' milestone-pill--t1' : ''}">
          <strong>Lv.3</strong>
          <span>${escapeHtml(track.milestone1.name)}</span>
          <span class="milestone-pill__chip">${escapeHtml(track.milestone1.chip)}</span>
        </span>
        <span class="milestone-pill${m2On ? ' milestone-pill--t2' : ''}">
          <strong>Lv.6</strong>
          <span>${escapeHtml(track.milestone2.name)}</span>
          <span class="milestone-pill__chip">${escapeHtml(track.milestone2.chip)}</span>
        </span>
      </div>
    `;

    const bindPreviewHover = (el: Element | null, nextLv: number) => {
      if (!el) return;
      const enter = () => {
        this.hoverUpgradePreview = { ...levels, [slot]: nextLv };
        this.renderStats();
      };
      const leave = () => {
        this.hoverUpgradePreview = null;
        this.renderStats();
      };
      el.addEventListener('pointerenter', enter);
      el.addEventListener('pointerleave', leave);
      el.addEventListener('focus', enter);
      el.addEventListener('blur', leave);
    };

    const upBtn = this.upgradeDeckEl.querySelector<HTMLButtonElement>('[data-upgrade-btn]');
    if (upBtn) {
      bindPreviewHover(upBtn, Math.min(MAX_PART_UPGRADE_LEVEL, currentLv + 1));
      upBtn.addEventListener('click', () => {
        const res = this.callbacks.onUpgradePart(partId);
        this.save = res.save;
        this.hoverUpgradePreview = null;
        if (res.ok) {
          this.celebrateLevelChange(slot, currentLv, res.newLevel);
        } else {
          this.callbacks.onPlaySfx('shield_hit');
        }
        this.refreshAllUpgradeUi();
      });
    }

    const sbDec = this.upgradeDeckEl.querySelector<HTMLButtonElement>('[data-sb-dec]');
    if (sbDec) {
      bindPreviewHover(sbDec, Math.max(0, currentLv - 1));
      sbDec.addEventListener('click', () => {
        const nextLv = Math.max(0, currentLv - 1);
        this.save = this.callbacks.onSetPartLevelSandbox(partId, nextLv);
        this.hoverUpgradePreview = null;
        this.celebrateLevelChange(slot, currentLv, nextLv);
        this.refreshAllUpgradeUi();
      });
    }

    const sbInc = this.upgradeDeckEl.querySelector<HTMLButtonElement>('[data-sb-inc]');
    if (sbInc) {
      bindPreviewHover(sbInc, Math.min(MAX_PART_UPGRADE_LEVEL, currentLv + 1));
      sbInc.addEventListener('click', () => {
        const nextLv = Math.min(MAX_PART_UPGRADE_LEVEL, currentLv + 1);
        this.save = this.callbacks.onSetPartLevelSandbox(partId, nextLv);
        this.hoverUpgradePreview = null;
        this.celebrateLevelChange(slot, currentLv, nextLv);
        this.refreshAllUpgradeUi();
      });
    }

    const pvpDec = this.upgradeDeckEl.querySelector<HTMLButtonElement>('[data-pvp-dec]');
    if (pvpDec) {
      bindPreviewHover(pvpDec, Math.max(0, currentLv - 1));
      pvpDec.addEventListener('click', () => {
        const nextLevels: VehicleUpgradeLevels = { ...levels, [slot]: Math.max(0, currentLv - 1) };
        const res = this.callbacks.onUpdatePvpUpgrades(this.draft.id, nextLevels);
        this.save = res.save;
        this.draft = cloneBlueprint(res.bp);
        this.originalPresetName = this.draft.isPreset ? this.draft.name : '';
        this.hoverUpgradePreview = null;
        this.callbacks.onUiClick();
        this.refreshAllUpgradeUi();
      });
    }

    const pvpInc = this.upgradeDeckEl.querySelector<HTMLButtonElement>('[data-pvp-inc]');
    if (pvpInc) {
      bindPreviewHover(pvpInc, Math.min(MAX_PART_UPGRADE_LEVEL, currentLv + 1));
      pvpInc.addEventListener('click', () => {
        if (usedPoints >= PVP_UPGRADE_POINT_BUDGET || currentLv >= MAX_PART_UPGRADE_LEVEL) return;
        const nextLevels: VehicleUpgradeLevels = { ...levels, [slot]: currentLv + 1 };
        const res = this.callbacks.onUpdatePvpUpgrades(this.draft.id, nextLevels);
        this.save = res.save;
        this.draft = cloneBlueprint(res.bp);
        this.originalPresetName = this.draft.isPreset ? this.draft.name : '';
        this.hoverUpgradePreview = null;
        this.celebrateLevelChange(slot, currentLv, currentLv + 1);
        this.refreshAllUpgradeUi();
      });
    }
  }

  setMode(mode: 'pve' | 'pvp'): void {
    this.garageMode = mode;
    this.hoverBlueprint = null;
    this.hoverUpgradePreview = null;
    this.refreshAllUpgradeUi();
  }

  setDeployLabel(label: string): void {
    this.deployBtnLabelEl.textContent = label;
  }

  updateMute(muted: boolean): void {
    this.muteBtn.setAttribute('aria-pressed', String(muted));
    this.muteBtn.innerHTML = muted ? UI_ICONS.volumeOff() : UI_ICONS.volumeOn();
  }

  updateSave(save: SaveData, muted: boolean, syncActive = false): void {
    this.save = save;
    this.scrapEl.textContent = String(save.scrap);
    this.sandboxInput.checked = save.sandboxAllUnlocked;
    this.updateMute(muted);
    const targetId = syncActive ? save.activeBlueprintId : this.draft.id;
    const chosen =
      save.blueprints.find((b) => b.id === targetId) ??
      save.blueprints.find((b) => b.id === save.activeBlueprintId) ??
      save.blueprints[0];
    if (chosen) {
      this.draft = cloneBlueprint(chosen);
      this.originalPresetName = this.draft.isPreset ? this.draft.name : '';
    }
    this.hoverBlueprint = null;
    this.hoverUpgradePreview = null;
    this.refreshAllUpgradeUi();
  }

  private syncBlueprintBar(): void {
    this.scrapEl.textContent = String(this.save.scrap);
    this.bpSelect.innerHTML = this.save.blueprints
      .map((bp) => {
        const unlocked = isBlueprintUnlocked(bp, this.save);
        const prefix = bp.isPreset ? (unlocked ? '★ ' : '🔒 ') : '';
        return `<option value="${escapeHtml(bp.id)}" ${bp.id === this.draft.id ? 'selected' : ''}>${prefix}${escapeHtml(bp.name)}</option>`;
      })
      .join('');
    this.bpNameInput.value = this.draft.name;
    this.deleteBtn.disabled = Boolean(this.draft.isPreset);
    const lockedParts = getLockedPartsInBlueprint(this.draft, this.save);
    if (lockedParts.length > 0) {
      this.stageTagEl.className = 'bm-badge bm-badge--crimson garage-stage__tag';
      this.stageTagEl.innerHTML = `${UI_ICONS.lock()}<span>${escapeHtml(this.draft.name)} · 含锁定×${lockedParts.length}</span>`;
    } else if (this.garageMode === 'pvp') {
      const used = sumUpgradePoints(this.getCurrentPvpLevels());
      this.stageTagEl.className = 'bm-badge bm-badge--cyan garage-stage__tag';
      this.stageTagEl.textContent = `${this.draft.name} · PVP ${used}/${PVP_UPGRADE_POINT_BUDGET}点`;
    } else {
      const totalLv = sumUpgradePoints(getPveLevelsForBlueprint(this.draft, this.save.partUpgrades));
      this.stageTagEl.className = 'bm-badge bm-badge--amber garage-stage__tag';
      this.stageTagEl.textContent = `${this.draft.name} · PVE 总Lv.${totalLv}`;
    }
  }

  private isUnlocked(part: PartDef): boolean {
    return isPartUnlockedByContext(part, {
      unlockedPartIds: this.save.unlockedPartIds,
      clearedStageIds: this.save.clearedStageIds,
      pvpWins: this.save.pvpRecord.wins,
      sandboxAllUnlocked: this.save.sandboxAllUnlocked,
      unlockedAchievementIds: this.save.unlockedAchievementIds,
    });
  }

  private triggerDenyFlash(card: HTMLElement): void {
    card.classList.remove('part-card--deny');
    void card.offsetWidth;
    card.classList.add('part-card--deny');
    window.setTimeout(() => card.classList.remove('part-card--deny'), 420);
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
      const hint = !unlocked ? getPartUnlockHint(part, this.save) : '';

      const card = document.createElement('button');
      card.type = 'button';
      card.className = `part-card${equipped ? ' part-card--equipped' : ''}${unlocked ? '' : ' part-card--locked'}`;
      card.setAttribute('aria-pressed', String(equipped));

      let swatchHtml = '';
      let leadingIcon = '';
      if (part.slot === 'paint') {
        const paint = part as PaintScheme;
        swatchHtml = `<div class="part-swatch"><span style="background:${paint.primaryColor}"></span><span style="background:${paint.secondaryColor}"></span><span style="background:${paint.accentColor}"></span></div>`;
      } else if (part.slot === 'pilot') {
        const pilot = part as PilotDef;
        leadingIcon = `<span class="pilot-helmet-chip" style="background:${pilot.helmetColor};color:${pilot.goggleColor};">${UI_ICONS.helmet()}</span>`;
        swatchHtml = `<div class="part-swatch"><span style="background:${pilot.helmetColor}"></span><span style="background:${pilot.scarfColor}"></span><span style="background:${pilot.goggleColor}"></span></div>`;
      }

      const footerHtml = equipped
        ? `<span class="bm-badge bm-badge--amber" style="min-block-size:24px;padding:0.1rem 0.45rem;font-size:0.72rem;">已装</span>`
        : unlocked
          ? `<span style="font-size:0.72rem;color:var(--muted-steel);font-weight:800;">装备</span>`
          : `<span class="bm-badge ${canBuy ? 'bm-badge--amber' : 'bm-badge--crimson'}" style="min-block-size:24px;padding:0.1rem 0.45rem;font-size:0.7rem;">${UI_ICONS.lock()}${escapeHtml(hint)}</span>`;

      const partLv =
        this.garageMode === 'pve' && isUpgradableSlot(part.slot)
          ? Math.max(0, this.save.partUpgrades[part.id as UpgradablePartId] ?? 0)
          : 0;
      const partLvBadge =
        partLv > 0
          ? `<span class="part-card__lv${partLv >= MILESTONE_TIER2_LEVEL ? ' part-card__lv--t2' : partLv >= MILESTONE_TIER1_LEVEL ? ' part-card__lv--t1' : ''}">Lv.${partLv}</span>`
          : '';

      const partTags = getPartSynergyTags(part.id);
      const synDotsHtml =
        partTags.length > 0
          ? `<span class="part-syn-tags">${partTags
              .map((tagId) => {
                const def = getSynergyDef(tagId);
                return `<span class="part-syn-dot" style="color:${def.color};border-color:${def.color};">${escapeHtml(def.name.slice(0, 2))}</span>`;
              })
              .join('')}</span>`
          : '';

      card.innerHTML = `
        <div class="part-card__top">
          <span class="part-card__name" style="display:inline-flex;align-items:center;gap:0.35rem;">${leadingIcon}${escapeHtml(part.name)}${partLvBadge}</span>
          <span class="part-card__tag">${escapeHtml(part.tag)}</span>
        </div>
        ${swatchHtml}
        <div class="part-card__metrics">${partMetricChips(part)}${synDotsHtml}</div>
        <div class="part-card__footer">
          <span class="garage-part-en">${escapeHtml(part.nameEn)}</span>
          ${footerHtml}
        </div>
      `;

      card.addEventListener('pointerenter', () => {
        this.hoverBlueprint = applyPartToBlueprint(this.draft, part);
        this.renderStats();
        this.renderSynergies();
      });
      card.addEventListener('pointerleave', () => {
        this.hoverBlueprint = null;
        this.renderStats();
        this.renderSynergies();
      });
      card.addEventListener('focus', () => {
        this.hoverBlueprint = applyPartToBlueprint(this.draft, part);
        this.renderStats();
        this.renderSynergies();
      });
      card.addEventListener('blur', () => {
        this.hoverBlueprint = null;
        this.renderStats();
        this.renderSynergies();
      });

      card.addEventListener('click', () => {
        if (!unlocked) {
          if (cost > 0) {
            const res = this.callbacks.onUnlockPart(part.id);
            this.save = res.save;
            if (res.ok) {
              this.callbacks.onUiUnlock();
              this.draft = applyPartToBlueprint(this.draft, part);
              if (this.draft.isPreset) {
                this.cloneDraftFromPreset(this.bpNameInput.value.trim() || this.draft.name);
              }
              this.save = this.callbacks.onSaveBlueprint(cloneBlueprint(this.draft));
              this.triggerSlotHighlight(part.slot, 0.55);
              this.refreshAllUpgradeUi();
              return;
            }
          }
          this.triggerDenyFlash(card);
          this.callbacks.onPlaySfx('shield_hit');
          return;
        }
        if (equipped) return;

        this.draft = applyPartToBlueprint(this.draft, part);
        this.hoverBlueprint = null;
        this.hoverUpgradePreview = null;
        if (this.draft.isPreset) {
          this.cloneDraftFromPreset(this.bpNameInput.value.trim() || this.draft.name);
        }
        this.save = this.callbacks.onSaveBlueprint(cloneBlueprint(this.draft));
        this.triggerSlotHighlight(part.slot, 0.55);
        this.callbacks.onUiEquip();
        this.refreshAllUpgradeUi();
      });

      grid.appendChild(card);
    }
  }

  private renderStats(): void {
    const baseBp = this.getEffectiveBlueprint(this.draft);
    const previewBp = this.getEffectiveBlueprint(
      this.hoverBlueprint ?? this.draft,
      this.hoverUpgradePreview,
    );
    const baseStats = computeCombatStats(baseBp);
    const previewStats = computeCombatStats(previewBp);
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
    if (this.highlightSlotTimer > 0) {
      this.highlightSlotTimer = Math.max(0, this.highlightSlotTimer - dtSec);
    }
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

    const displayBp = this.getEffectiveBlueprint(
      this.hoverBlueprint ?? this.draft,
      this.hoverUpgradePreview,
    );
    this.ctx.save();
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.renderer.renderVehiclePreview(this.ctx, displayBp, w, h, {
      scale: Math.min(w / 320, h / 210) * 1.45,
      facing: this.facing,
      timeSec: this.elapsedSec,
      showGrid: true,
      showGroundShadow: true,
      showEmblem: true,
      highlightSlot: this.emblemBtnHovered
        ? 'hull'
        : this.highlightSlotTimer > 0
          ? this.highlightSlotTarget
          : null,
      fireDemo: this.fireDemoTimer > 0,
      meleeDemo: this.meleeDemoTimer > 0,
      bgMode: 'hangar',
    });

    // Interactive aiming sightline + reticle overlay when hovering preview canvas
    if (this.aimCursor) {
      const originX = w * 0.5 + this.facing * 22;
      const originY = h * 0.52;
      const dx = this.aimCursor.x - originX;
      const dy = this.aimCursor.y - originY;
      const deg = Math.round((Math.atan2(dy, dx) * 180) / Math.PI);

      this.ctx.save();
      this.ctx.strokeStyle = 'rgba(255, 208, 107, 0.55)';
      this.ctx.lineWidth = 1.5;
      this.ctx.setLineDash([6, 5]);
      this.ctx.beginPath();
      this.ctx.moveTo(originX, originY);
      this.ctx.lineTo(this.aimCursor.x, this.aimCursor.y);
      this.ctx.stroke();
      this.ctx.setLineDash([]);

      this.ctx.strokeStyle = '#ffd06b';
      this.ctx.lineWidth = 2;
      this.ctx.beginPath();
      this.ctx.arc(this.aimCursor.x, this.aimCursor.y, 10, 0, Math.PI * 2);
      this.ctx.stroke();
      this.ctx.beginPath();
      this.ctx.moveTo(this.aimCursor.x - 15, this.aimCursor.y);
      this.ctx.lineTo(this.aimCursor.x - 6, this.aimCursor.y);
      this.ctx.moveTo(this.aimCursor.x + 6, this.aimCursor.y);
      this.ctx.lineTo(this.aimCursor.x + 15, this.aimCursor.y);
      this.ctx.moveTo(this.aimCursor.x, this.aimCursor.y - 15);
      this.ctx.lineTo(this.aimCursor.x, this.aimCursor.y - 6);
      this.ctx.moveTo(this.aimCursor.x, this.aimCursor.y + 6);
      this.ctx.lineTo(this.aimCursor.x, this.aimCursor.y + 15);
      this.ctx.stroke();

      this.ctx.font = '700 11px ui-monospace, Menlo, monospace';
      this.ctx.fillStyle = '#ffd06b';
      this.ctx.fillText(`${deg}°`, this.aimCursor.x + 14, this.aimCursor.y - 10);
      this.ctx.restore();
    }

    this.ctx.restore();
  }
}
