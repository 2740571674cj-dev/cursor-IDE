import {
    ChevronDown,
    ChevronRight,
    FileCode,
    FileText,
    MoreHorizontal,
    FolderPlus,
    Activity,
    AlertTriangle
} from 'lucide-react';
import { useState, useEffect } from 'react';
import type { WorkspaceNode } from '../types';

// Safe IPC import pattern for Vite + Electron (nodeIntegration: true)
const ipcRenderer = (window as any).require ? (window as any).require('electron').ipcRenderer : null;

interface FileItemProps {
    node: WorkspaceNode;
    active?: boolean;
    indent?: number;
    onClick?: (path: string) => void;
    onToggle?: (path: string) => void;
    expandedFolders: Set<string>;
}

const FileItem = ({ node, active, indent = 0, onClick, onToggle, expandedFolders }: FileItemProps) => {
    const isExpanded = expandedFolders.has(node.path);

    return (
        <div className="select-none">
            <div
                onClick={() => {
                    if (node.type === 'folder') {
                        onToggle?.(node.path);
                    } else {
                        onClick?.(node.path);
                    }
                }}
                className={`flex items-center gap-1.5 py-1 px-2 text-sm cursor-pointer transition-colors
                    ${active ? 'bg-[#37373d] text-white border-l-2 border-[#ec4899]' : 'text-[#a1a1aa] hover:bg-[#2a2a2b] hover:text-[#e4e4e7] border-l-2 border-transparent'}
                `}
                style={{ paddingLeft: `${indent * 12 + 8}px` }}
            >
                <div className="w-4 h-4 flex items-center justify-center shrink-0">
                    {node.type === 'folder' ? (
                        isExpanded ? <ChevronDown className="w-3.5 h-3.5 text-[#a1a1aa]" /> : <ChevronRight className="w-3.5 h-3.5 text-[#a1a1aa]" />
                    ) : (
                        node.name.endsWith('.py') ? <FileCode className="w-3.5 h-3.5 text-yellow-400" /> :
                            node.name.endsWith('.md') ? <FileText className="w-3.5 h-3.5 text-blue-400" /> :
                                node.name.endsWith('.json') ? <FileCode className="w-3.5 h-3.5 text-yellow-200" /> :
                                    node.name.endsWith('.txt') ? <FileText className="w-3.5 h-3.5 text-gray-400" /> :
                                        <FileCode className="w-3.5 h-3.5 text-[#a1a1aa]" />
                    )}
                </div>
                <span className="truncate">{node.name}</span>
            </div>
            {node.type === 'folder' && isExpanded && node.children && (
                <div>
                    {node.children.map(child => (
                        <FileItem
                            key={child.path}
                            node={child}
                            indent={indent + 1}
                            active={active} // Only files are active usually, but passed down
                            onClick={onClick}
                            onToggle={onToggle}
                            expandedFolders={expandedFolders}
                        />
                    ))}
                </div>
            )}
        </div>
    );
};

interface SidebarProps {
    onSettingsClick?: () => void;
    onConsoleClick?: () => void;
    consoleHasError?: boolean;
    consoleIsTyping?: boolean;
    onFileClick?: (path: string) => void;
    openFiles?: string[];
    activeFile?: string | null;
    /** Controlled workspace path – App is the single source of truth */
    workspacePath: string;
    /** Called when user explicitly opens a new folder from the Sidebar */
    onWorkspaceSelect?: (path: string) => void;
}

const Sidebar = ({ onSettingsClick, onConsoleClick, consoleHasError, consoleIsTyping, onFileClick, openFiles = [], activeFile, workspacePath, onWorkspaceSelect }: SidebarProps) => {
    const [editorsExpanded, setEditorsExpanded] = useState(true);
    const [fileTree, setFileTree] = useState<WorkspaceNode[]>([]);
    const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());
    const [loading, setLoading] = useState(false);
    const [showHidden, setShowHidden] = useState(false);

    // Derive workspace name from the controlled prop
    const workspaceName = workspacePath
        ? (workspacePath.split(/[\\/]/).pop() || workspacePath).toUpperCase()
        : 'NO FOLDER OPEN';

    // Best-effort cleanup: stop watching the current workspace on unmount or path change.
    useEffect(() => {
        return () => {
            if (!ipcRenderer || !workspacePath) return;
            try { ipcRenderer.invoke('workspace:unwatch', workspacePath); } catch { /* ignore */ }
        };
    }, [workspacePath]);

    /** Internal: load file tree for a given path (no state side-effects beyond tree/loading). */
    const loadTree = async (path: string) => {
        if (!path || !ipcRenderer) return;
        setLoading(true);
        try {
            const tree = await ipcRenderer.invoke('workspace:getTree', { workspacePath: path, showHidden });
            setFileTree(tree);
            // Start watching for filesystem changes (best-effort).
            try { await ipcRenderer.invoke('workspace:watch', path); } catch { /* ignore */ }
        } catch (err) {
            console.error('Failed to load workspace tree:', err);
        } finally {
            setLoading(false);
        }
    };

    // React to controlled workspacePath prop changes: load tree whenever it changes.
    useEffect(() => {
        if (!workspacePath) {
            setFileTree([]);
            return;
        }
        loadTree(workspacePath);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [workspacePath, showHidden]);

    // Refresh explorer tree when filesystem changes (debounced in main).
    useEffect(() => {
        if (!ipcRenderer) return;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const onChanged = (_: any, { workspacePath: changedWs }: any) => {
            if (!changedWs || !workspacePath) return;
            if (String(changedWs) !== String(workspacePath)) return;
            loadTree(workspacePath);
        };
        ipcRenderer.on('workspace:changed', onChanged);
        return () => {
            ipcRenderer.removeListener('workspace:changed', onChanged);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [workspacePath, showHidden]);

    /** User explicitly clicks "Open Folder" – only this triggers onWorkspaceSelect callback to App. */
    const handleOpenFolder = async () => {
        if (!ipcRenderer) return;
        const path = await ipcRenderer.invoke('workspace:selectDirectory');
        if (path) {
            onWorkspaceSelect?.(path);
        }
    };

    const toggleFolder = (path: string) => {
        const newSet = new Set(expandedFolders);
        if (newSet.has(path)) {
            newSet.delete(path);
        } else {
            newSet.add(path);
        }
        setExpandedFolders(newSet);
    };

    // Helper to find node active state in recursive tree? 
    // Actually activeFile is the full path now, so we can just compare.

    return (
        <div className="w-64 h-full bg-[#18181b]/90 border-r border-[#27272a]/50 flex flex-col text-[#a1a1aa] flex-shrink-0 select-none backdrop-blur-sm relative">
            <div className="h-9 flex items-center justify-between px-3 border-b border-[#27272a]/50 bg-[#18181b]/50">
                <span className="text-xs font-semibold tracking-wider text-[#a1a1aa]">资源管理器</span>
                <MoreHorizontal className="w-4 h-4 hover:text-white cursor-pointer p-0.5 rounded hover:bg-[#2a2a2b]" />
            </div>

            <div className="flex-1 overflow-y-auto py-2 custom-scrollbar pb-10">
                {/* Open Editors Section */}
                <div className="px-1">
                    <div
                        className="flex items-center gap-1 py-1 px-1 text-xs font-bold text-[#e4e4e7] uppercase tracking-wider cursor-pointer hover:bg-[#2a2a2b]"
                        onClick={() => setEditorsExpanded(!editorsExpanded)}
                    >
                        {editorsExpanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                        <span>打开的编辑器</span>
                    </div>
                    {editorsExpanded && openFiles.length > 0 && (
                        <div className="mt-1 flex flex-col">
                            {openFiles.map(path => {
                                const name = path.split(/[\\/]/).pop(); // Display basename
                                return (
                                    <div
                                        key={path}
                                        onClick={() => onFileClick?.(path)}
                                        className={`flex items-center gap-1.5 py-1 px-2 text-sm cursor-pointer transition-colors pl-4
                                            ${activeFile === path ? 'bg-[#37373d] text-white border-l-2 border-[#ec4899]' : 'text-[#a1a1aa] hover:bg-[#2a2a2b] hover:text-[#e4e4e7] border-l-2 border-transparent'}
                                        `}
                                    >
                                        <FileCode className="w-3.5 h-3.5 text-[#a1a1aa]" />
                                        <span className="truncate">{name}</span>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>

                {/* Real File Tree Section */}
                <div className="mt-4 px-1">
                    <div className="flex items-center justify-between py-1 px-1 group">
                        <div className="flex items-center gap-1 text-xs font-bold text-[#e4e4e7] uppercase tracking-wider cursor-pointer truncate">
                            <ChevronDown className="w-3 h-3" />
                            <span className="truncate" title={workspaceName}>{workspaceName}</span>
                        </div>
                        <div
                            className="hidden group-hover:flex p-1 hover:bg-[#3f3f46] rounded cursor-pointer"
                            onClick={handleOpenFolder}
                            title="Open Folder"
                        >
                            <FolderPlus className="w-3.5 h-3.5 text-white" />
                        </div>
                    </div>

                    {fileTree.length === 0 ? (
                        <div className="mt-4 flex flex-col items-center justify-center text-center px-4">
                            {loading ? (
                                <span className="text-xs text-[#52525b]">加载中...</span>
                            ) : (
                                <>
                                    <span className="text-xs text-[#52525b] mb-2">
                                        {workspacePath ? '文件夹为空或仅包含隐藏文件' : '未打开文件夹'}
                                    </span>
                                    {workspacePath && (
                                        <label className="flex items-center gap-2 text-[11px] text-[#71717a] mb-2 select-none cursor-pointer">
                                            <input
                                                type="checkbox"
                                                checked={showHidden}
                                                onChange={(e) => setShowHidden(e.target.checked)}
                                            />
                                            显示隐藏文件
                                        </label>
                                    )}
                                    <button
                                        onClick={handleOpenFolder}
                                        className="px-3 py-1.5 bg-[#27272a] hover:bg-[#3f3f46] text-[#e4e4e7] text-xs rounded transition-colors"
                                    >
                                        {workspacePath ? '打开其他文件夹' : '打开文件夹'}
                                    </button>
                                </>
                            )}
                        </div>
                    ) : (
                        <div className="mt-1 flex flex-col">
                            {fileTree.map(node => (
                                <FileItem
                                    key={node.path}
                                    node={node}
                                    indent={0}
                                    active={activeFile === node.path}
                                    onClick={onFileClick}
                                    onToggle={toggleFolder}
                                    expandedFolders={expandedFolders}
                                />
                            ))}
                        </div>
                    )}
                </div>
            </div>

            <div className="absolute bottom-0 left-0 w-full p-2 border-t border-[#27272a]/50 bg-[#18181b]">
                <div className="flex flex-col gap-1">
                    <button
                        onClick={onSettingsClick}
                        className="text-xs text-[#a1a1aa] hover:text-[#e4e4e7] font-medium transition-colors w-full text-left px-2 py-1 rounded hover:bg-[#27272a]"
                    >
                        设置
                    </button>
                    <button
                        onClick={onConsoleClick}
                        className="text-xs text-[#a1a1aa] hover:text-[#e4e4e7] font-medium transition-colors w-full text-left px-2 py-1 rounded hover:bg-[#27272a] flex items-center gap-2"
                        title="Activity Console"
                    >
                        <span className="relative inline-flex items-center">
                            <Activity className="w-3.5 h-3.5" />
                            {(consoleHasError || consoleIsTyping) && (
                                <span
                                    className={`absolute -right-1 -top-1 w-2 h-2 rounded-full ${consoleHasError ? 'bg-red-400' : 'bg-yellow-400'}`}
                                />
                            )}
                        </span>
                        <span>全程控制台</span>
                        {consoleHasError && <AlertTriangle className="w-3.5 h-3.5 text-red-300 ml-auto" />}
                    </button>
                </div>
            </div>
        </div>
    );
};

export default Sidebar;
