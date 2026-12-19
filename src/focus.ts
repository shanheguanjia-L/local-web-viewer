/** 事件時間以各文件的 timeOrigin + timeStamp 比較，不能以收到訊息的時間代替。 */
export class FocusGate {
  private outside = -Infinity;
  private click = -Infinity;
  private tab = -Infinity;
  approved = false;

  leave(at: number, tab = false): void {
    this.outside = Math.max(this.outside, at);
    this.tab = tab ? at : -Infinity;
    this.approved = false;
  }

  /** 只供原生關卡的隔離執行環境呼叫。 */
  pointer(at: number, now: number): boolean {
    // Date.now() 只有整毫秒，事件時間可能多出小數。兩個通道的同一次點擊只收一次。
    if (!Number.isFinite(at) || at >= now + 1 || now - at >= 1000 ||
        at <= this.outside || at <= this.click || this.approved) return false;
    this.click = at;
    return true;
  }

  /** 換手開始時仍新鮮、或換手中才收到的點擊，最多等到按下後 3 秒。 */
  pointerDeadline(started: number): number {
    return this.click > this.outside && started - this.click < 1000 ? this.click + 3000 : -Infinity;
  }

  canEnter(at: number, started = at): boolean {
    return this.approved || (at + 1 > this.click && at < this.pointerDeadline(started)) ||
      (this.tab === this.outside && at >= this.tab && at - this.tab < 150);
  }

  approve(at: number, started = at): boolean {
    if (!this.canEnter(at, started)) return false;
    this.approved = true;
    this.tab = this.click = -Infinity;
    return true;
  }
}

export function shouldPull(interrupted: boolean, inLeaf: boolean, typing: boolean): boolean {
  return interrupted && !inLeaf && typing;
}

export function loadGrace(now: number, rendered: number, touched: number): boolean {
  return now - rendered < 3000 && touched < rendered;
}
