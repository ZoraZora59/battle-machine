import {
  LOGICAL_HEIGHT,
  LOGICAL_WIDTH,
  createNeutralInput,
  type GameMode,
  type InputState,
} from '@shared/index';

export interface InputManagerOptions {
  onTogglePause?: () => void;
  onQuickRestart?: () => void;
  onToggleMute?: () => void;
  onFirstGesture?: () => boolean | Promise<boolean | void> | void;
  onNeutralize?: () => void;
}

export interface PlayerAimReference {
  screenX: number;
  screenY: number;
  facing: 1 | -1;
  cameraX?: number;
  cameraY?: number;
}

export interface PointerAimState {
  active: boolean;
  logicalX: number;
  logicalY: number;
  firingPrimary: boolean;
  firingSecondary: boolean;
  shielding: boolean;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

function hasOpenModalDialog(): boolean {
  return Boolean(document.querySelector('dialog[open]'));
}

function isPauseDialogOpen(): boolean {
  const dlg = document.getElementById('pause-dialog') as HTMLDialogElement | null;
  return Boolean(dlg?.open);
}

function isResultDialogOpen(): boolean {
  const dlg = document.getElementById('result-dialog') as HTMLDialogElement | null;
  return Boolean(dlg?.open);
}

function isChipDraftDialogOpen(): boolean {
  const dlg = document.getElementById('chip-draft-dialog') as HTMLDialogElement | null;
  return Boolean(dlg?.open);
}

const MOUSE_MOVE_DEADZONE_PX = 3;

export class InputManager {
  private readonly keys = new Set<string>();
  private readonly options: InputManagerOptions;
  private battleCanvas: HTMLCanvasElement | null = null;
  private pointerTarget: HTMLElement | null = null;
  private attached = false;
  private battleActive = false;
  private resultActive = false;
  private local2P = false;
  private isPvp = true;
  private gestureListenersActive = false;

  private mouseLeftDown = false;
  private mouseMiddleDown = false;
  private mouseRightDown = false;
  private pointerActive = false;
  private mouseLogicalX = LOGICAL_WIDTH * 0.5;
  private mouseLogicalY = LOGICAL_HEIGHT * 0.5;
  private lastClientX: number | null = null;
  private lastClientY: number | null = null;

  private lastGamepadPausePressed = false;

  private readonly boundKeyDown = (e: KeyboardEvent) => this.handleKeyDown(e);
  private readonly boundKeyUp = (e: KeyboardEvent) => this.handleKeyUp(e);
  private readonly boundBlur = () => {
    this.reset();
    this.options.onNeutralize?.();
  };
  private readonly boundVisibilityChange = () => {
    if (document.hidden) {
      this.reset();
      this.options.onNeutralize?.();
    }
  };
  private readonly boundPointerDown = (e: PointerEvent) => this.handlePointerDown(e);
  private readonly boundPointerMove = (e: PointerEvent) => this.handlePointerMove(e);
  private readonly boundPointerUp = (e: PointerEvent) => this.handlePointerUp(e);
  private readonly boundPointerCancel = () => {
    this.mouseLeftDown = false;
    this.mouseMiddleDown = false;
    this.mouseRightDown = false;
    this.options.onNeutralize?.();
  };
  private readonly boundContextMenu = (e: MouseEvent) => {
    if (this.battleActive && !this.local2P && !hasOpenModalDialog()) {
      e.preventDefault();
    }
  };
  private readonly boundGlobalGesture = () => {
    const res = this.options.onFirstGesture?.();
    if (res && typeof (res as Promise<boolean | void>).then === 'function') {
      void (res as Promise<boolean | void>)
        .then((ok) => {
          if (ok !== false) this.removeGestureListeners();
        })
        .catch(() => {
          this.removeGestureListeners();
        });
    } else if (res !== false) {
      this.removeGestureListeners();
    }
  };

  constructor(options: InputManagerOptions = {}) {
    this.options = options;
  }

  attach(canvas?: HTMLCanvasElement | null): void {
    if (canvas !== undefined && canvas !== this.battleCanvas) {
      this.detachCanvas();
      this.battleCanvas = canvas;
      if (this.attached && this.battleCanvas) {
        this.attachCanvas(this.battleCanvas);
      }
    }
    if (this.attached) return;
    this.attached = true;
    window.addEventListener('keydown', this.boundKeyDown);
    window.addEventListener('keyup', this.boundKeyUp);
    window.addEventListener('blur', this.boundBlur);
    document.addEventListener('visibilitychange', this.boundVisibilityChange);
    this.gestureListenersActive = true;
    window.addEventListener('pointerdown', this.boundGlobalGesture, { passive: true });
    window.addEventListener('keydown', this.boundGlobalGesture, { passive: true });
    if (this.battleCanvas) {
      this.attachCanvas(this.battleCanvas);
    }
  }

  disarmFirstGesture(): void {
    this.removeGestureListeners();
  }

  private removeGestureListeners(): void {
    if (!this.gestureListenersActive) return;
    this.gestureListenersActive = false;
    window.removeEventListener('pointerdown', this.boundGlobalGesture);
    window.removeEventListener('keydown', this.boundGlobalGesture);
  }

  setBattleCanvas(canvas: HTMLCanvasElement | null): void {
    if (canvas === this.battleCanvas) return;
    this.detachCanvas();
    this.battleCanvas = canvas;
    if (this.attached && this.battleCanvas) {
      this.attachCanvas(this.battleCanvas);
    }
  }

  setBattleMode(mode: GameMode): void {
    this.isPvp = mode === 'pvp';
  }

  setMode(opts: {
    battleActive: boolean;
    local2P: boolean;
    resultActive?: boolean;
    isPvp?: boolean;
  }): void {
    this.battleActive = opts.battleActive;
    this.resultActive = Boolean(opts.resultActive);
    this.local2P = opts.local2P;
    if (typeof opts.isPvp === 'boolean') {
      this.isPvp = opts.isPvp;
    }
    if (!opts.battleActive) {
      this.mouseLeftDown = false;
      this.mouseMiddleDown = false;
      this.mouseRightDown = false;
      this.pointerActive = false;
      this.lastClientX = null;
      this.lastClientY = null;
    }
  }

  getPointerState(): PointerAimState {
    return {
      active: this.battleActive && !this.local2P && this.pointerActive,
      logicalX: this.mouseLogicalX,
      logicalY: this.mouseLogicalY,
      firingPrimary: this.mouseLeftDown,
      firingSecondary: this.mouseRightDown || this.keys.has('KeyF'),
      shielding:
        this.isPvp &&
        (this.mouseMiddleDown ||
          this.keys.has('ShiftLeft') ||
          this.keys.has('ShiftRight') ||
          this.keys.has('KeyQ')),
    };
  }

  reset(): void {
    this.keys.clear();
    this.mouseLeftDown = false;
    this.mouseMiddleDown = false;
    this.mouseRightDown = false;
    this.lastClientX = null;
    this.lastClientY = null;
  }

  detach(): void {
    if (!this.attached) return;
    this.attached = false;
    window.removeEventListener('keydown', this.boundKeyDown);
    window.removeEventListener('keyup', this.boundKeyUp);
    window.removeEventListener('blur', this.boundBlur);
    document.removeEventListener('visibilitychange', this.boundVisibilityChange);
    this.removeGestureListeners();
    this.detachCanvas();
    this.reset();
  }

  private applyGamepad(gp: Gamepad, target: InputState, facing: 1 | -1, pvpMode: boolean): boolean {
    const deadzone = 0.25;
    const ax = gp.axes[0] ?? 0;
    const ay = gp.axes[1] ?? 0;
    const dLeft = Boolean(gp.buttons[14]?.pressed);
    const dRight = Boolean(gp.buttons[15]?.pressed);
    const dUp = Boolean(gp.buttons[12]?.pressed);
    const dDown = Boolean(gp.buttons[13]?.pressed);

    if (ax < -deadzone || dLeft) target.left = true;
    if (ax > deadzone || dRight) target.right = true;
    if (ay < -deadzone || dUp) target.up = true;
    if (ay > deadzone || dDown) target.down = true;
    if (gp.buttons[0]?.pressed || gp.buttons[4]?.pressed) target.jump = true;
    if (gp.buttons[2]?.pressed || gp.buttons[7]?.pressed) target.firePrimary = true;
    if (gp.buttons[1]?.pressed || gp.buttons[6]?.pressed) target.fireSecondary = true;
    if (pvpMode) {
      if (gp.buttons[3]?.pressed || gp.buttons[5]?.pressed) target.shield = true;
    } else {
      if (gp.buttons[5]?.pressed) target.dash = true;
      if (gp.buttons[3]?.pressed) target.overdrive = true;
    }
    if (gp.buttons[8]?.pressed) target.interact = true;

    const rx = gp.axes[2] ?? 0;
    const ry = gp.axes[3] ?? 0;
    if (Math.hypot(rx, ry) > 0.3) {
      target.aimAngle = Math.atan2(ry, rx);
      return true;
    }
    if (target.up && !target.left && !target.right) {
      target.aimAngle = facing >= 0 ? -Math.PI / 3 : (-2 * Math.PI) / 3;
      return true;
    }
    return false;
  }

  sample(p1Ref?: PlayerAimReference, p2Facing: 1 | -1 = -1): { p1: InputState; p2: InputState } {
    const p1 = createNeutralInput();
    const p2 = createNeutralInput();

    if (!this.battleActive || hasOpenModalDialog()) {
      return { p1, p2 };
    }

    p1.left = this.keys.has('KeyA');
    p1.right = this.keys.has('KeyD');
    p1.up = this.keys.has('KeyW');
    p1.down = this.keys.has('KeyS');
    p1.jump = this.keys.has('KeyW') || this.keys.has('Space');
    p1.firePrimary = this.keys.has('KeyJ') || (!this.local2P && this.mouseLeftDown);
    p1.fireSecondary =
      this.keys.has('KeyK') || (!this.local2P && (this.mouseRightDown || this.keys.has('KeyF')));
    p1.interact = this.keys.has('KeyE');

    if (this.isPvp) {
      // Preserve exact PVP bindings with zero conflicts (2P local / online).
      p1.shield =
        this.keys.has('KeyL') ||
        this.keys.has('ShiftLeft') ||
        (!this.local2P &&
          (this.keys.has('ShiftRight') || this.keys.has('KeyQ') || this.mouseMiddleDown));
      p1.dash = false;
      p1.overdrive = false;
    } else {
      // Non-PVP modes (pve, endless, boss_rush, tutorial, test_range): dash & overdrive.
      p1.shield = false;
      p1.dash =
        this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.keys.has('KeyL');
      p1.overdrive = this.keys.has('KeyQ') || this.keys.has('KeyX');
    }

    const baseFacing = p1Ref?.facing ?? 1;
    let p1Aim = baseFacing >= 0 ? 0 : Math.PI;
    if (this.pointerActive && p1Ref && !this.local2P) {
      const dx = this.mouseLogicalX - p1Ref.screenX;
      const dy = this.mouseLogicalY - p1Ref.screenY;
      if (dx * dx + dy * dy > 16) {
        p1Aim = Math.atan2(dy, dx);
      }
      p1.aimX = this.mouseLogicalX + (p1Ref.cameraX ?? 0);
      p1.aimY = this.mouseLogicalY + (p1Ref.cameraY ?? 0);
    } else if (p1.up && !p1.left && !p1.right) {
      p1Aim = baseFacing >= 0 ? -Math.PI / 3 : (-2 * Math.PI) / 3;
    } else if (p1.up && p1.right) {
      p1Aim = -Math.PI / 5;
    } else if (p1.up && p1.left) {
      p1Aim = (-4 * Math.PI) / 5;
    } else if (p1.right) {
      p1Aim = 0;
    } else if (p1.left) {
      p1Aim = Math.PI;
    }
    p1.aimAngle = p1Aim;

    if (this.local2P) {
      p2.left = this.keys.has('ArrowLeft');
      p2.right = this.keys.has('ArrowRight');
      p2.up = this.keys.has('ArrowUp');
      p2.down = this.keys.has('ArrowDown');
      p2.jump = this.keys.has('ArrowUp') || this.keys.has('Numpad0') || this.keys.has('Period');
      p2.firePrimary = this.keys.has('KeyN') || this.keys.has('Numpad1');
      p2.fireSecondary = this.keys.has('KeyM') || this.keys.has('Numpad2');
      p2.shield = this.keys.has('Comma') || this.keys.has('Numpad3');
      if (p2.up && !p2.left && !p2.right) {
        p2.aimAngle = p2Facing >= 0 ? -Math.PI / 3 : (-2 * Math.PI) / 3;
      } else if (p2.up && p2.right) {
        p2.aimAngle = -Math.PI / 5;
      } else if (p2.up && p2.left) {
        p2.aimAngle = (-4 * Math.PI) / 5;
      } else if (p2.right) {
        p2.aimAngle = 0;
      } else if (p2.left) {
        p2.aimAngle = Math.PI;
      } else {
        p2.aimAngle = p2Facing >= 0 ? 0 : Math.PI;
      }
    }

    // Basic Gamepad support (pad 0 -> P1, pad 1 -> P2 in local 2P)
    const gamepads =
      typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
    const connected = Array.from(gamepads).filter((g): g is Gamepad => Boolean(g && g.connected));
    const gp0 = connected[0];
    if (gp0) {
      const startPressed = Boolean(gp0.buttons[9]?.pressed);
      if (startPressed && !this.lastGamepadPausePressed) {
        this.options.onTogglePause?.();
      }
      this.lastGamepadPausePressed = startPressed;
      this.applyGamepad(gp0, p1, baseFacing, this.isPvp);
    } else {
      this.lastGamepadPausePressed = false;
    }
    if (this.local2P && connected[1]) {
      this.applyGamepad(connected[1], p2, p2Facing, true);
    }

    return { p1, p2 };
  }

  private attachCanvas(canvas: HTMLCanvasElement): void {
    this.pointerTarget = canvas.parentElement ?? canvas;
    this.pointerTarget.addEventListener('pointerdown', this.boundPointerDown);
    window.addEventListener('pointermove', this.boundPointerMove);
    window.addEventListener('pointerup', this.boundPointerUp);
    window.addEventListener('pointercancel', this.boundPointerCancel);
    this.pointerTarget.addEventListener('contextmenu', this.boundContextMenu);
  }

  private detachCanvas(): void {
    if (!this.pointerTarget && !this.battleCanvas) return;
    if (this.pointerTarget) {
      this.pointerTarget.removeEventListener('pointerdown', this.boundPointerDown);
      this.pointerTarget.removeEventListener('contextmenu', this.boundContextMenu);
      this.pointerTarget = null;
    }
    window.removeEventListener('pointermove', this.boundPointerMove);
    window.removeEventListener('pointerup', this.boundPointerUp);
    window.removeEventListener('pointercancel', this.boundPointerCancel);
  }

  private updateMouseCoords(e: PointerEvent): void {
    if (!this.battleCanvas) return;
    const rect = this.battleCanvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const rawX = ((e.clientX - rect.left) / rect.width) * LOGICAL_WIDTH;
    const rawY = ((e.clientY - rect.top) / rect.height) * LOGICAL_HEIGHT;
    this.mouseLogicalX = Math.max(0, Math.min(LOGICAL_WIDTH, rawX));
    this.mouseLogicalY = Math.max(0, Math.min(LOGICAL_HEIGHT, rawY));
  }

  private handlePointerDown(e: PointerEvent): void {
    if (!this.battleActive || hasOpenModalDialog() || this.local2P) return;
    if (e.target instanceof Element && e.target.closest('button, dialog, input, select, label, a')) {
      return;
    }
    if (e.button === 1) {
      e.preventDefault();
    }
    this.updateMouseCoords(e);
    this.lastClientX = e.clientX;
    this.lastClientY = e.clientY;
    this.pointerActive = true;
    if (e.button === 0) {
      this.mouseLeftDown = true;
    } else if (e.button === 1) {
      this.mouseMiddleDown = true;
    } else if (e.button === 2) {
      this.mouseRightDown = true;
    }
  }

  private handlePointerMove(e: PointerEvent): void {
    if (!this.battleActive || !this.battleCanvas || this.local2P) return;
    this.updateMouseCoords(e);
    const rect = this.battleCanvas.getBoundingClientRect();
    const inside =
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom;
    const dragging = this.mouseLeftDown || this.mouseMiddleDown || this.mouseRightDown;
    if (!inside && !dragging) return;

    if (this.lastClientX !== null && this.lastClientY !== null) {
      if (Math.hypot(e.clientX - this.lastClientX, e.clientY - this.lastClientY) < MOUSE_MOVE_DEADZONE_PX) {
        return;
      }
    }
    this.lastClientX = e.clientX;
    this.lastClientY = e.clientY;
    this.pointerActive = true;
  }

  private handlePointerUp(e: PointerEvent): void {
    if (e.button === 0) {
      this.mouseLeftDown = false;
    } else if (e.button === 1) {
      this.mouseMiddleDown = false;
    } else if (e.button === 2) {
      this.mouseRightDown = false;
    }
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (isEditableElement(e.target)) {
      return;
    }

    const code = e.code;
    const isScrollKey =
      code === 'Space' ||
      code === 'ArrowUp' ||
      code === 'ArrowDown' ||
      code === 'ArrowLeft' ||
      code === 'ArrowRight';

    if (this.battleActive && isScrollKey && !hasOpenModalDialog()) {
      e.preventDefault();
    }

    if (hasOpenModalDialog()) {
      if (isChipDraftDialogOpen()) {
        return;
      }
      if (!e.repeat) {
        if (code === 'KeyP' && isPauseDialogOpen() && this.battleActive) {
          e.preventDefault();
          this.options.onTogglePause?.();
          return;
        }
        if (code === 'KeyR' && (this.battleActive || this.resultActive || isResultDialogOpen())) {
          e.preventDefault();
          this.options.onQuickRestart?.();
          return;
        }
      }
      return;
    }

    if (!e.repeat) {
      if (this.battleActive && (code === 'Escape' || code === 'KeyP')) {
        e.preventDefault();
        this.options.onTogglePause?.();
        return;
      }
      if ((this.battleActive || this.resultActive) && code === 'KeyR') {
        e.preventDefault();
        this.options.onQuickRestart?.();
        return;
      }
      if (code === 'KeyM' && !this.local2P) {
        this.options.onToggleMute?.();
        return;
      }
    }

    if (
      !this.mouseLeftDown &&
      !this.mouseMiddleDown &&
      !this.mouseRightDown &&
      (code === 'KeyJ' || code === 'KeyK')
    ) {
      this.pointerActive = false;
    }

    this.keys.add(code);
  }

  private handleKeyUp(e: KeyboardEvent): void {
    this.keys.delete(e.code);
  }
}
