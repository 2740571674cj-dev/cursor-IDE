import { useState, useEffect } from 'react';
import { FileDiff, Check, X, Loader2 } from 'lucide-react';
// @ts-ignore
import ReactDiffViewer from 'react-diff-viewer-continued';

const { ipcRenderer } = (window as any).require('electron');

interface Change {
    path: string;
    op: 'write' | 'delete';
    content: string; // New content
    absolutePath: string;
}

interface PendingChangesPanelProps {
    workspacePath: string;
    onClose: () => void;
}

const PendingChangesPanel = ({ workspacePath, onClose }: PendingChangesPanelProps) => {
    const [changes, setChanges] = useState<Change[]>([]);
    const [loading, setLoading] = useState(true);
    const [originalContents, setOriginalContents] = useState<Record<string, string>>({});
    const [selectedFile, setSelectedFile] = useState<string | null>(null);
    const [committing, setCommitting] = useState(false);

    useEffect(() => {
        const loadChanges = async () => {
            setLoading(true);
            try {
                const pending: Change[] = await ipcRenderer.invoke('shadow:getPendingChanges', workspacePath);
                setChanges(pending);

                // Load original content for diff
                const originals: Record<string, string> = {};
                for (const change of pending) {
                    // We need to read the original file from disk (bypassing shadow read which returns new content)
                    // Actually `workspace:readFile` uses `readFile` which uses `fs`.
                    // BUT `workspace:readFile` in main.js uses `fs.readFile`.
                    // It does NOT use `ShadowManager`.
                    // So calling `workspace:readFile` gets the DISK version (original).
                    // This is exactly what we want for diff!
                    try {
                        const content = await ipcRenderer.invoke('workspace:readFile', change.absolutePath);
                        originals[change.path] = content;
                    } catch {
                        originals[change.path] = ''; // New file?
                    }
                }
                setOriginalContents(originals);

                if (pending.length > 0) {
                    setSelectedFile(prev => prev || pending[0].path);
                }
            } catch (err) {
                console.error('Failed to load changes:', err);
            } finally {
                setLoading(false);
            }
        };

        loadChanges();
    }, [workspacePath]);

    const handleCommit = async () => {
        setCommitting(true);
        try {
            await ipcRenderer.invoke('shadow:commit', workspacePath);
            onClose();
        } catch (err) {
            console.error('Failed to commit:', err);
        } finally {
            setCommitting(false);
        }
    };

    const handleDiscard = async () => {
        if (confirm('Are you sure you want to discard all changes?')) {
            await ipcRenderer.invoke('shadow:discard', workspacePath);
            onClose();
        }
    };

    if (loading) return <div className="p-4 text-center text-[#a1a1aa]"><Loader2 className="animate-spin inline mr-2" />Loading changes...</div>;

    if (changes.length === 0) {
        return (
            <div className="flex flex-col items-center justify-center p-8 text-[#52525b]">
                <Check className="w-8 h-8 mb-2 opacity-50" />
                <span>No pending changes</span>
                <button onClick={onClose} className="mt-4 px-3 py-1 bg-[#27272a] hover:bg-[#3f3f46] rounded text-[#e4e4e7] text-xs">
                    Close
                </button>
            </div>
        );
    }

    const selectedChange = changes.find(c => c.path === selectedFile);

    return (
        <div className="flex flex-col h-full bg-[#09090b] text-[#e4e4e7]">
            {/* Header */}
            <div className="flex items-center justify-between p-4 border-b border-[#27272a]">
                <h2 className="font-medium flex items-center gap-2">
                    <FileDiff className="w-4 h-4 text-blue-400" />
                    Pending Changes ({changes.length})
                </h2>
                <div className="flex gap-2">
                    <button
                        onClick={handleDiscard}
                        className="px-3 py-1.5 bg-[#27272a] hover:bg-red-500/20 hover:text-red-400 rounded text-xs transition-colors"
                    >
                        Discard
                    </button>
                    <button
                        onClick={handleCommit}
                        disabled={committing}
                        className="px-3 py-1.5 bg-green-600 hover:bg-green-500 text-white rounded text-xs flex items-center gap-1 transition-colors disabled:opacity-50"
                    >
                        {committing && <Loader2 className="w-3 h-3 animate-spin" />}
                        Apply to Workspace
                    </button>
                    <button onClick={onClose} className="px-2 hover:text-white text-[#a1a1aa]"><X className="w-4 h-4" /></button>
                </div>
            </div>

            {/* Content */}
            <div className="flex-1 flex overflow-hidden">
                {/* File List */}
                <div className="w-64 border-r border-[#27272a] overflow-y-auto custom-scrollbar bg-[#18181b]/50">
                    {changes.map(change => (
                        <div
                            key={change.path}
                            className={`px-3 py-2 text-sm cursor-pointer hover:bg-[#27272a] truncate flex items-center gap-2 transition-colors ${selectedFile === change.path ? 'bg-[#27272a] text-blue-400 border-l-2 border-blue-400 pl-2.5' : 'text-[#a1a1aa]'}`}
                            onClick={() => setSelectedFile(change.path)}
                        >
                            {change.op === 'delete' && <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-500/10 text-red-400 border border-red-500/20">DEL</span>}
                            <span className="truncate">{change.path}</span>
                        </div>
                    ))}
                </div>

                {/* Diff View */}
                <div className="flex-1 overflow-y-auto custom-scrollbar bg-[#0d1117]">
                    {selectedChange ? (
                        <ReactDiffViewer
                            oldValue={originalContents[selectedChange.path] || ''}
                            newValue={selectedChange.op === 'delete' ? '' : selectedChange.content}
                            splitView={true}
                            useDarkTheme={true}
                            styles={{
                                variables: {
                                    dark: {
                                        diffViewerBackground: '#0d1117',
                                        diffViewerColor: '#e6edf3',
                                        addedBackground: '#033a16',
                                        addedColor: '#e6edf3',
                                        removedBackground: '#450d0d',
                                        removedColor: '#e6edf3',
                                        wordAddedBackground: '#095c1c',
                                        wordRemovedBackground: '#751414',
                                        addedGutterBackground: '#042711',
                                        removedGutterBackground: '#300808',
                                        gutterBackground: '#0d1117',
                                        gutterColor: '#6e7681',
                                        diffViewerTitleBackground: '#161b22',
                                        diffViewerTitleColor: '#e6edf3',
                                        diffViewerTitleBorderColor: '#30363d',
                                    }
                                },
                            }}
                        />
                    ) : (
                        <div className="h-full flex items-center justify-center text-[#52525b]">Select a file to view diff</div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default PendingChangesPanel;
