import { useState, useMemo } from 'react';
import { FolderOpen, GitBranch, Terminal, Search, X, Settings, ArrowRight, Command, ChevronRight } from 'lucide-react';

// Safe IPC import
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ipcRenderer = (window as any).require?.('electron')?.ipcRenderer;

interface RecentProject {
    name: string;
    path: string;
}

interface WelcomeDashboardProps {
    recentProjects: RecentProject[];
    onOpenProject: (path: string) => void;
    onSettingsClick: () => void;
}

/* ────────────────────────────────────────
   Enhanced UI Components
   ──────────────────────────────────────── */

const ActionCard = ({ icon: Icon, label, description, onClick }: { icon: React.ElementType; label: string; description: string; onClick: () => void }) => (
    <button
        onClick={onClick}
        className="group flex flex-col items-start gap-3 w-full p-5 rounded-xl bg-white/[0.03] hover:bg-white/[0.06] border border-white/[0.05] hover:border-white/10 transition-all duration-300 hover:scale-[1.02] text-left cursor-pointer backdrop-blur-sm"
    >
        <div className="p-2 rounded-lg bg-white/5 group-hover:bg-white/10 transition-colors">
            <Icon className="w-5 h-5 text-[#a1a1aa] group-hover:text-white transition-colors" />
        </div>
        <div>
            <div className="text-sm text-[#e4e4e7] font-medium mb-0.5">{label}</div>
            <div className="text-xs text-[#71717a] group-hover:text-[#a1a1aa] transition-colors">{description}</div>
        </div>
    </button>
);

const DialogOverlay = ({ children, onClose }: { children: React.ReactNode; onClose: () => void }) => (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 animate-in fade-in duration-200">
        <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
        <div className="relative bg-[#18181b] border border-[#27272a] rounded-xl shadow-2xl w-full max-w-lg overflow-hidden animate-in zoom-in-95 slide-in-from-bottom-2 duration-200" onClick={e => e.stopPropagation()}>
            {children}
            <button onClick={onClose} className="absolute top-4 right-4 text-[#71717a] hover:text-[#e4e4e7] transition-colors p-1 rounded-md hover:bg-white/5">
                <X className="w-4 h-4" />
            </button>
        </div>
    </div>
);

const CloneDialog = ({ onClose }: { onClose: () => void }) => {
    const [url, setUrl] = useState('');
    const [status, setStatus] = useState<'idle' | 'cloning' | 'done' | 'error'>('idle');
    const [error, setError] = useState('');

    const handleClone = async () => {
        if (!url.trim() || !ipcRenderer) return;
        setStatus('cloning');
        try {
            const result = await ipcRenderer.invoke('workspace:cloneRepo', { url: url.trim() });
            if (result?.ok) {
                setStatus('done');
                setTimeout(onClose, 800);
            } else {
                setStatus('error');
                setError(result?.error || '克隆失败');
            }
        } catch (e) {
            setStatus('error');
            setError(String(e));
        }
    };

    return (
        <DialogOverlay onClose={onClose}>
            <div className="p-6">
                <h3 className="text-lg font-medium text-[#e4e4e7] mb-1">Clone Repository</h3>
                <p className="text-sm text-[#a1a1aa] mb-6">Enter a repository URL to clone and open.</p>

                <div className="flex gap-2 mb-4">
                    <div className="flex-1 relative">
                        <GitBranch className="absolute left-3 top-2.5 w-4 h-4 text-[#71717a]" />
                        <input
                            autoFocus
                            type="text"
                            value={url}
                            onChange={(e) => setUrl(e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter') handleClone(); if (e.key === 'Escape') onClose(); }}
                            placeholder="https://github.com/username/repo.git"
                            className="w-full bg-[#27272a]/50 border border-[#3f3f46] rounded-lg pl-10 pr-4 py-2 text-sm text-[#e4e4e7] outline-none focus:border-[#52525b] focus:bg-[#27272a] transition-all placeholder-[#52525b]"
                        />
                    </div>
                </div>

                <div className="flex justify-end gap-3">
                    <button onClick={onClose} className="px-4 py-2 text-sm text-[#a1a1aa] hover:text-[#e4e4e7] transition-colors">Cancel</button>
                    <button
                        onClick={handleClone}
                        disabled={status === 'cloning' || !url.trim()}
                        className="px-4 py-2 bg-white text-black hover:bg-[#e4e4e7] text-sm font-medium rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
                    >
                        {status === 'cloning' ? 'Cloning...' : 'Clone Repo'}
                        {status !== 'cloning' && <ArrowRight className="w-3.5 h-3.5" />}
                    </button>
                </div>
                {status === 'error' && <div className="text-xs text-red-400 mt-4 px-3 py-2 bg-red-500/10 border border-red-500/20 rounded-md">{error}</div>}
                {status === 'done' && <div className="text-xs text-green-400 mt-4 px-3 py-2 bg-green-500/10 border border-green-500/20 rounded-md">Repository cloned successfully!</div>}
            </div>
        </DialogOverlay>
    );
};

const SSHDialog = ({ onClose }: { onClose: () => void }) => {
    const [host, setHost] = useState('');

    const handleConnect = async () => {
        if (!host.trim() || !ipcRenderer) return;
        try { await ipcRenderer.invoke('workspace:sshConnect', { host: host.trim() }); } catch { /* */ }
        onClose();
    };

    return (
        <DialogOverlay onClose={onClose}>
            <div className="p-6">
                <h3 className="text-lg font-medium text-[#e4e4e7] mb-1">Connect via SSH</h3>
                <p className="text-sm text-[#a1a1aa] mb-6">Enter user@hostname to connect properly.</p>

                <div className="flex gap-2 mb-4">
                    <div className="flex-1 relative">
                        <Terminal className="absolute left-3 top-2.5 w-4 h-4 text-[#71717a]" />
                        <input
                            autoFocus
                            type="text"
                            value={host}
                            onChange={(e) => setHost(e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter') handleConnect(); if (e.key === 'Escape') onClose(); }}
                            placeholder="user@hostname"
                            className="w-full bg-[#27272a]/50 border border-[#3f3f46] rounded-lg pl-10 pr-4 py-2 text-sm text-[#e4e4e7] outline-none focus:border-[#52525b] focus:bg-[#27272a] transition-all placeholder-[#52525b]"
                        />
                    </div>
                </div>

                <div className="flex justify-end gap-3">
                    <button onClick={onClose} className="px-4 py-2 text-sm text-[#a1a1aa] hover:text-[#e4e4e7] transition-colors">Cancel</button>
                    <button
                        onClick={handleConnect}
                        disabled={!host.trim()}
                        className="px-4 py-2 bg-white text-black hover:bg-[#e4e4e7] text-sm font-medium rounded-lg transition-colors disabled:opacity-50 flex items-center gap-2"
                    >
                        Connect
                        <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                </div>
                <div className="text-[11px] text-[#52525b] mt-4 text-center">SSH host connection is a placeholder feature.</div>
            </div>
        </DialogOverlay>
    );
};

/* ════════════════════════════════════════
   WelcomeDashboard (Main)
   ════════════════════════════════════════ */
const WelcomeDashboard = ({ recentProjects, onOpenProject, onSettingsClick }: WelcomeDashboardProps) => {
    const [activeDialog, setActiveDialog] = useState<'clone' | 'ssh' | null>(null);
    const [searchQuery, setSearchQuery] = useState('');
    const [showAll, setShowAll] = useState(false);

    const handleOpenProject = async () => {
        if (!ipcRenderer) return;
        const path = await ipcRenderer.invoke('workspace:selectDirectory');
        if (path) onOpenProject(path);
    };

    // Filter projects based on search query
    const filteredProjects = useMemo(() => {
        if (!searchQuery) return recentProjects;
        const q = searchQuery.toLowerCase();
        return recentProjects.filter(p => p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q));
    }, [recentProjects, searchQuery]);

    const displayProjects = useMemo(() => {
        if (searchQuery) return filteredProjects;
        return showAll ? recentProjects : recentProjects.slice(0, 5);
    }, [recentProjects, filteredProjects, showAll, searchQuery]);

    const parentDir = (p: string) => {
        const parts = p.replace(/\\/g, '/').split('/');
        parts.pop();
        return parts.length > 0 ? parts.slice(-2).join('/') : p;
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#09090b] text-[#e4e4e7] font-sans selection:bg-white/20 overflow-hidden">
            {/* Ambient Background Effects */}
            <div className="absolute top-[-20%] right-[-10%] w-[60%] h-[60%] bg-purple-900/10 blur-[150px] rounded-full pointer-events-none" />
            <div className="absolute bottom-[-20%] left-[-10%] w-[60%] h-[60%] bg-blue-900/10 blur-[150px] rounded-full pointer-events-none" />

            {/* Top Right Actions */}
            <div className="absolute top-8 right-8 flex items-center gap-4 z-20">
                <button
                    onClick={onSettingsClick}
                    className="p-2 text-[#71717a] hover:text-[#e4e4e7] hover:bg-white/5 rounded-lg transition-colors"
                    title="Settings"
                >
                    <Settings className="w-5 h-5" />
                </button>
            </div>

            <div className="max-w-4xl w-full h-full p-12 flex flex-col items-center justify-center z-10 animate-in fade-in duration-500">
                {/* Logo Section */}
                <div className="flex flex-col items-center mb-12">
                    <div className="mb-6 relative">
                        <div className="absolute inset-0 bg-white/20 blur-xl rounded-full opacity-0 hover:opacity-100 transition-opacity duration-500" />
                        <Command className="w-16 h-16 text-[#e4e4e7]" strokeWidth={1} />
                    </div>
                    <h1 className="text-4xl font-light tracking-tight text-white mb-2">Cursor</h1>
                    <p className="text-[#71717a] text-sm tracking-wide">The AI-first Code Editor</p>
                </div>

                <div className="w-full max-w-2xl grid grid-cols-1 md:grid-cols-2 gap-12">
                    {/* Left Column: Actions */}
                    <div className="space-y-4">
                        <h2 className="text-xs font-semibold text-[#52525b] uppercase tracking-wider mb-4 px-1">Start</h2>
                        <div className="grid grid-cols-1 gap-3">
                            <ActionCard
                                icon={FolderOpen}
                                label="Open Project"
                                description="Open a local folder or file"
                                onClick={handleOpenProject}
                            />
                            <ActionCard
                                icon={GitBranch}
                                label="Clone Repository"
                                description="Clone from GitHub or URL"
                                onClick={() => setActiveDialog('clone')}
                            />
                            <ActionCard
                                icon={Terminal}
                                label="Connect via SSH"
                                description="Connect to remote server"
                                onClick={() => setActiveDialog('ssh')}
                            />
                        </div>
                    </div>

                    {/* Right Column: Recent Projects */}
                    <div className="flex flex-col h-[320px]">
                        <h2 className="text-xs font-semibold text-[#52525b] uppercase tracking-wider mb-4 px-1 flex items-center justify-between">
                            <span>Recent</span>
                            {searchQuery && <span className="text-[10px] bg-white/10 px-1.5 py-0.5 rounded text-[#e4e4e7]">{filteredProjects.length}</span>}
                        </h2>

                        {/* Search Input */}
                        <div className="relative mb-3 group">
                            <Search className="absolute left-3 top-2.5 w-4 h-4 text-[#52525b] group-focus-within:text-[#a1a1aa] transition-colors" />
                            <input
                                type="text"
                                placeholder="Search projects..."
                                value={searchQuery}
                                onChange={e => setSearchQuery(e.target.value)}
                                className="w-full bg-white/[0.03] border border-white/[0.05] focus:border-white/10 rounded-lg pl-9 pr-3 py-2 text-sm text-[#e4e4e7] outline-none placeholder-[#52525b] transition-all"
                            />
                            {searchQuery && (
                                <button
                                    onClick={() => setSearchQuery('')}
                                    className="absolute right-2 top-2 p-0.5 text-[#52525b] hover:text-[#e4e4e7] rounded hover:bg-white/10"
                                >
                                    <X className="w-3.5 h-3.5" />
                                </button>
                            )}
                        </div>

                        {/* Project List */}
                        <div className="flex-1 overflow-y-auto custom-scrollbar -mx-2 px-2 space-y-0.5">
                            {displayProjects.length === 0 ? (
                                <div className="text-sm text-[#52525b] text-center py-8">
                                    {searchQuery ? 'No matching projects' : 'No recent projects'}
                                </div>
                            ) : (
                                displayProjects.map((proj, idx) => (
                                    <button
                                        key={`${proj.path}-${idx}`}
                                        onClick={() => onOpenProject(proj.path)}
                                        className="w-full group flex items-center justify-between py-2 px-3 rounded-lg hover:bg-white/[0.04] transition-colors text-left"
                                    >
                                        <div className="min-w-0">
                                            <div className="text-sm text-[#d4d4d8] group-hover:text-white truncate transition-colors">{proj.name}</div>
                                            <div className="text-[11px] text-[#52525b] group-hover:text-[#71717a] truncate transition-colors">{parentDir(proj.path)}</div>
                                        </div>
                                        <ChevronRight className="w-3.5 h-3.5 text-[#52525b] opacity-0 group-hover:opacity-100 transition-all -translate-x-2 group-hover:translate-x-0" />
                                    </button>
                                ))
                            )}
                        </div>

                        {/* Footer / Show All */}
                        {!searchQuery && recentProjects.length > 5 && (
                            <div className="mt-2 pt-2 border-t border-white/[0.05]">
                                <button
                                    onClick={() => setShowAll(!showAll)}
                                    className="text-xs text-[#71717a] hover:text-[#e4e4e7] transition-colors flex items-center gap-1"
                                >
                                    {showAll ? 'Show less' : `View all (${recentProjects.length})`}
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {/* Dialogs */}
            {activeDialog === 'clone' && <CloneDialog onClose={() => setActiveDialog(null)} />}
            {activeDialog === 'ssh' && <SSHDialog onClose={() => setActiveDialog(null)} />}
        </div>
    );
};

export default WelcomeDashboard;
