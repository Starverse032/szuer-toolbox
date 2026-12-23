/**
 * 【自定义课程】标签页的专属样式。
 * 写在 `.ts` 字符串中以兼容 Node 原生 TS 加载测试。
 */

export const CUSTOM_TAB_CSS = `
.sztb-bkxk-grid-wrap {
  display: grid;
  grid-template-columns: 20px repeat(7, minmax(0, 1fr));
  gap: 2px;
  align-items: stretch;
  font-size: 10px;
}

.sztb-bkxk-gh {
  text-align: center;
  color: var(--sztb-text-dim);
  font-weight: 600;
  padding: 2px 0;
}

.sztb-bkxk-gs {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--sztb-text-dim);
  font-variant-numeric: tabular-nums;
  font-size: 9.5px;
}

.sztb-bkxk-gc {
  min-height: 18px;
  border-radius: 4px;
  background: var(--sztb-bg-alt);
  border: 1px solid transparent;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 600;
  font-size: 9.5px;
  color: #1e293b;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 0 2px;
  cursor: default;
}

.sztb-bkxk-gc[data-filled="true"] {
  border-color: var(--sztb-border-strong);
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.25);
}

.sztb-bkxk-gc[data-conflict="true"] {
  border: 1.5px solid var(--sztb-danger);
  background-color: var(--sztb-danger-bg);
  background-image: repeating-linear-gradient(
    -45deg,
    color-mix(in srgb, var(--sztb-danger) 28%, transparent),
    color-mix(in srgb, var(--sztb-danger) 28%, transparent) 3px,
    transparent 3px,
    transparent 7px
  );
  color: var(--sztb-danger-text);
  font-weight: 800;
  font-size: 11px;
  text-shadow: 0 0 3px var(--sztb-bg-panel);
}

.sztb-bkxk-seg {
  border: 1px solid var(--sztb-border);
  border-radius: 8px;
  background: var(--sztb-bg);
  padding: 7px 9px 8px;
  margin-bottom: 6px;
}

.sztb-bkxk-seghead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 5px;
  font-size: 12px;
  font-weight: 500;
  color: var(--sztb-text-dim);
}

.sztb-bkxk-grid {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 5px 8px;
  align-items: center;
}

.sztb-bkxk-grid > .sztb-bkxk-key {
  font-size: 12px;
  color: var(--sztb-text-dim);
  white-space: nowrap;
}

.sztb-bkxk-line {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.sztb-input.sztb-bkxk-num {
  width: 48px;
  text-align: center;
}

.sztb-select.sztb-bkxk-parity {
  width: auto;
}

.sztb-bkxk-amp {
  font-size: 12px;
  color: var(--sztb-text-dim);
}

.sztb-bkxk-item {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 8px 9px;
  margin-bottom: 6px;
  border-radius: 8px;
  border: 1px solid var(--sztb-border);
  background: var(--sztb-surface);
}

.sztb-bkxk-item:last-child { margin-bottom: 0; }

.sztb-bkxk-item:hover {
  border-color: var(--sztb-border-strong);
}

.sztb-bkxk-color {
  flex: 0 0 auto;
  width: 5px;
  height: 32px;
  border-radius: 999px;
  border: 1px solid rgba(15, 23, 42, 0.14);
}

.sztb-bkxk-itemmain {
  flex: 1 1 auto;
  min-width: 0;
}

.sztb-bkxk-name {
  display: block;
  font-size: 12.5px;
  font-weight: 600;
}

.sztb-bkxk-meta {
  display: block;
  margin-top: 1px;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--sztb-text-dim);
  word-break: break-word;
}

.sztb-bkxk-item[data-off="true"] {
  opacity: 0.7;
}

.sztb-bkxk-item[data-off="true"] .sztb-bkxk-name {
  color: var(--sztb-text-dim);
  text-decoration: line-through;
}

.sztb-bkxk-ops {
  flex: 0 0 auto;
  display: flex;
  gap: 4px;
}

.sztb-bkxk-item input[type="checkbox"] {
  flex: 0 0 auto;
  margin: 0;
  width: 15px;
  height: 15px;
  accent-color: var(--sztb-accent);
  cursor: pointer;
}

.sztb-bkxk-warn {
  border-left-color: var(--sztb-danger);
  color: var(--sztb-danger-text);
  background: var(--sztb-danger-bg);
}

.sztb-bkxk-bad {
  color: var(--sztb-danger);
}
`;
