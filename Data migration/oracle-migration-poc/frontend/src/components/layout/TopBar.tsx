import React from 'react';
import { IconChevronRight, IconSettings, IconLogout } from '../ui/Icons';
import { useAuth, userInitial } from '../../context/AuthContext';
import './TopBar.css';

interface TopBarProps {
  /** Current page name, shown as the active breadcrumb segment. */
  page: string;
}

const TopBar: React.FC<TopBarProps> = ({ page }) => {
  const { user, logout } = useAuth();

  return (
  <header className="topbar">
    <nav className="crumbs" aria-label="Breadcrumb">
      <span className="crumb">Agentic Ops</span>
      <IconChevronRight size={14} />
      <span className="crumb current">{page}</span>
    </nav>

    <div className="topbar-actions">
      <span className="pill pill-green">
        <span className="dot dot-green" />
        All systems operational
      </span>
      <button type="button" className="icon-btn" aria-label="Settings">
        <IconSettings size={17} />
      </button>
      <span className="topbar-avatar" title={user?.username}>
        {userInitial(user)}
      </span>
      <button
        type="button"
        className="icon-btn"
        onClick={logout}
        aria-label="Log out"
        title="Log out"
      >
        <IconLogout size={17} />
      </button>
    </div>
  </header>
  );
};

export default TopBar;
