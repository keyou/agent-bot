import {
  createElement, ArrowLeft, ArrowRight, ArrowUpRight, BookOpen, Check, CloudOff, CodeXml, Copy, Eye, EyeOff,
  Gift, History, KeyRound, Laptop, Link, LockKeyhole, LogOut, Mail, Monitor, MonitorSmartphone,
  Moon, Plus, RefreshCw, Search, ShieldCheck, Smartphone, Sun, Terminal, Ticket, UserRound, Waypoints, X,
} from 'lucide';
import '../assets/workspace-theme.css';

const icons = {
  ArrowLeft, ArrowRight, ArrowUpRight, BookOpen, Check, CloudOff, CodeXml, Copy, Eye, EyeOff, Gift, History, KeyRound,
  Laptop, Link, LockKeyhole, LogOut, Mail, Monitor, MonitorSmartphone, Moon, Plus, RefreshCw, Search,
  ShieldCheck, Smartphone, Sun, Terminal, Ticket, UserRound, Waypoints, X,
};
export const icon = name => createElement(icons[name], { width: 17, height: 17, 'aria-hidden': 'true', 'stroke-width': 1.8 });

export function setupAppearance() {
  for (const node of document.querySelectorAll('[data-icon]')) node.prepend(icon(node.dataset.icon));
  const key = 'agentbot-workspace-theme';
  const button = document.getElementById('theme');
  const system = matchMedia('(prefers-color-scheme: dark)');
  const apply = theme => {
    let value = theme;
    try { value ??= JSON.parse(localStorage.getItem(key) || 'null'); } catch { /* Use system preference. */ }
    const dark = value === 'dark' || (value !== 'light' && system.matches);
    document.documentElement.dataset.workspaceTheme = dark ? 'dark' : 'light';
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#1a1b1d' : '#ffffff');
    if (button) {
      button.replaceChildren(icon(dark ? 'Sun' : 'Moon'));
      button.title = dark ? '切换到浅色模式' : '切换到深色模式';
      button.setAttribute('aria-label', button.title);
    }
  };
  if (button) button.onclick = () => {
    const next = document.documentElement.dataset.workspaceTheme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Use current page only. */ }
    apply(next);
  };
  window.addEventListener('storage', event => { if (!event.key || event.key === key) apply(); });
  system.addEventListener('change', () => apply());
  apply();
}
