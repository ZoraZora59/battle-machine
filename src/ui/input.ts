import {
  LOGICAL_HEIGHT,
  LOGICAL_WIDTH,
  createNeutralInput,
  type InputState,
} from '@shared/index';

export interface InputManagerOptions {
  onTogglePause?: () => void;
  onQuickRestart?: () => void;
  onToggleMute?: () => void;
  onFirstGesture?: () => void;
}

export interface PlayerAimReference {
  screenX: number;
  screenY: number;
  facing: 1 | -1;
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

export class InputManager {
  private readonly keys = new Set<string>();
  private readonly options: InputManagerOptions;
  private battleCanvas: HTMLCanvasElement | null = null;
  private attached = false;
  private battleActive = false;
  private local2P = false;

  private mouseLeftDown = false;
  private mouseRightDown = false;
  private pointerActive = false;
  private mouseLogicalX = LOGICAL_WIDTH * 0.5;
  private mouseLogicalY = LOGICAL_HEIGHT * 0.5;

  private readonly boundKeyDown = (e: KeyboardEvent) => this.handleKeyDown(e);
  private readonly boundKeyUp = (e: KeyboardEvent) => this.handleKeyUp(e);
  private readonly boundBlur = () => this.reset();
  private readonly boundPointerDown = (e: PointerEvent) => this.handlePointerDown(e);
  private readonly boundPointerMove = (e: PointerEvent) => this.handlePointerMove(e);
  private readonly boundPointerUp = (e: PointerEvent) => this.handlePointerUp(e);
  private readonly boundPointerLeave = () => {
    this.mouseLeftDown = false;
    this.mouseRightDown = false;
  };
  private readonly boundContextMenu = (e: MouseEvent) => {
    if (this.battleActive) {
      e.preventDefault();
    }
  };
  private readonly boundGlobalGesture = () => {
    this.options.onFirstGesture?.();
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
    window.addEventListener('pointerdown', this.boundGlobalGesture, { passive: true });
    window.addEventListener('keydown', this.boundGlobalGesture, { passive: true });
    if (this.battleCanvas) {
      this.attachCanvas(this.battleCanvas);
    }
  }

  setBattleCanvas(canvas: HTMLCanvasElement | null): void {
    if (canvas === this.battleCanvas) return;
    this.detachCanvas();
    this.battleCanvas = canvas;
    if (this.attached && this.battleCanvas) {
      this.attachCanvas(this.battleCanvas);
    }
  }

  setMode(opts: { battleActive: boolean; local2P: boolean }): void {
    this.battleActive = opts.battleActive;
    this.local2P = opts.local2P;
    if (!opts.battleActive) {
      this.mouseLeftDown = false;
      this.mouseRightDown = false;
      this.pointerActive = false;
    }
  }

  reset(): void {
    this.keys.clear();
    this.mouseLeftDown = false;
    this.mouseRightDown = false;
  }

  detach(): void {
    if (!this.attached) return;
    this.attached = false;
    window.removeEventListener('keydown', this.boundKeyDown);
    window.removeEventListener('keyup', this.boundKeyUp);
    window.removeEventListener('blur', this.boundBlur);
    window.removeEventListener('pointerdown', this.boundGlobalGesture);
    window.removeEventListener('keydown', this.boundGlobalGesture);
    this.detachCanvas();
    this.reset();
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
    p1.firePrimary = this.keys.has('KeyJ') || this.mouseLeftDown;
    p1.fireSecondary = this.keys.has('KeyK') || this.mouseRightDown;
    p1.shield = this.keys.has('KeyL') || this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    p1.interact = this.keys.has('KeyE');

    const baseFacing = p1Ref?.facing ?? 1;
    let p1Aim = baseFacing >= 0 ? 0 : Math.PI;
    if (this.pointerActive && p1Ref && !this.local2P) {
      const dx = this.mouseLogicalX - p1Ref.screenX;
      const dy = this.mouseLogicalY - p1Ref.screenY;
      if (dx * dx + dy * dy > 16) {
        p1Aim = Math.atan2(dy, dx);
      }
      p1.aimX = this.mouseLogicalX;
      p1.aimY = this.mouseLogicalY;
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
      p2.jump = this.keys.has('ArrowUp');
      p2.firePrimary = this.keys.has('KeyN') || this.keys.has('Numpad1');
      p2.fireSecondary = this.keys.has('KeyM') || this.keys.has('Numpad2');
      p2.shield = this.keys.has('Comma') || this.keys.has('Numpad3');
      if (p2.up && p2.right) {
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

    return { p1, p2 };
  }

  private attachCanvas(canvas: HTMLCanvasElement): void {
    canvas.addEventListener('pointerdown', this.boundPointerDown);
    window.addEventListener('pointermove', this.boundPointerMove);
    window.addEventListener('pointerup', this.boundPointerUp);
    canvas.addEventListener('pointerleave', this.boundPointerLeave);
    canvas.addEventListener('contextmenu', this.boundContextMenu);
  }

  private detachCanvas(): void {
    if (!this.battleCanvas) return;
    this.battleCanvas.removeEventListener('pointerdown', this.boundPointerDown);
    window.removeEventListener('pointermove', this.boundPointerMove);
    window.removeEventListener('pointerup', this.boundPointerUp);
    this.battleCanvas.removeEventListener('pointerleave', this.boundPointerLeave);
    this.battleCanvas.removeEventListener('contextmenu', this.boundContextMenu);
  }

  private updateMouseCoords(e: PointerEvent): void {
    if (!this.battleCanvas) return;
    const rect = this.battleCanvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    this.mouseLogicalX = ((e.clientX - rect.left) / rect.width) * LOGICAL_WIDTH;
    this.mouseLogicalY = ((e.clientY - rect.top) / rect.height) * LOGICAL_HEIGHT;
  }

  private handlePointerDown(e: PointerEvent): void {
    if (!this.battleActive || hasOpenModalDialog()) return;
    this.updateMouseCoords(e);
    this.pointerActive = true;
    if (e.button === 0) {
      this.mouseLeftDown = true;
    } else if (e.button === 2) {
      this.mouseRightDown = true;
    }
  }

  private handlePointerMove(e: PointerEvent): void {
    if (!this.battleActive || !this.battleCanvas) return;
    this.updateMouseCoords(e);
    const rect = this.battleCanvas.getBoundingClientRect();
    if (
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom
    ) {
      this.pointerActive = true;
    }
  }

  private handlePointerUp(e: PointerEvent): void {
    if (e.button === 0) {
      this.mouseLeftDown = false;
    } else if (e.button === 2) {
      this.mouseRightDown = false;
    }
  }

  private handleKeyDown(e: KeyboardEvent): void {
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
      if (!e.repeat && code === 'KeyR' && this.battleActive) {
        this.options.onQuickRestart?.();
      }
      return;
    }

    if (!e.repeat) {
      if (this.battleActive && (code === 'Escape' || code === 'KeyP')) {
        e.preventDefault();
        this.options.onTogglePause?.();
        return;
      }
      if (this.battleActive && code === 'KeyR') {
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
      code === 'KeyJ' ||
      code === 'KeyK' ||
      code === 'KeyW' ||
      code === 'KeyA' ||
      code === 'KeyS' ||
      code === 'KeyD'
    ) {
      if (!this.mouseLeftDown && !this.mouseRightDown && (code === 'KeyJ' || code === 'KeyK')) {
        this.pointerActive = false;
      }
    }

    this.keys.add(code);
  }

  private handleKeyUp(e: KeyboardEvent): void {
    this.keys.delete(e.code);
  }
}
