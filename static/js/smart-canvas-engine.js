// smart-canvas-engine.js — Viewport Virtualization, Diff Undo/Redo, Incremental Sync, Topology Layout & Smart Snap
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    }
    if (root && typeof root === 'object') {
        root.SmartCanvasEngine = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    function rectsIntersect(a, b) {
        if (!a || !b) return false;
        return a.x <= b.x + b.width && a.x + a.width >= b.x && a.y <= b.y + b.height && a.y + a.height >= b.y;
    }

    function normalizeRect(raw) {
        const x = Number(raw?.x) || 0;
        const y = Number(raw?.y) || 0;
        const w = Math.max(1, Number(raw?.width ?? raw?.w) || 120);
        const h = Math.max(1, Number(raw?.height ?? raw?.h) || 120);
        return { x, y, width: w, height: h };
    }

    /* ==================== 1. Viewport Virtualizer ==================== */
    const ViewportVirtualizer = {
        computeWorldViewport(viewport, viewWidth, viewHeight, overscanScreenPx = 680) {
            const rawScale = Number(viewport?.scale);
            const scale = (Number.isFinite(rawScale) && rawScale > 0) ? Math.max(0.01, rawScale) : 1;
            const vx = Number(viewport?.x) || 0;
            const vy = Number(viewport?.y) || 0;
            const vw = Math.max(1, Number(viewWidth) || 1280);
            const vh = Math.max(1, Number(viewHeight) || 800);
            const padWorld = Math.max(160, (Number(overscanScreenPx) || 680) / scale);
            return {
                x: (-vx) / scale - padWorld,
                y: (-vy) / scale - padWorld,
                width: vw / scale + padWorld * 2,
                height: vh / scale + padWorld * 2,
                scale
            };
        },

        filterVisibleNodes(nodes, getRect, worldBox, pinnedIds = null, virtualizeThreshold = 48) {
            const list = Array.isArray(nodes) ? nodes : [];
            if (list.length <= virtualizeThreshold || !worldBox) {
                return list.slice();
            }
            const pinned = pinnedIds instanceof Set ? pinnedIds : new Set(pinnedIds || []);
            const visibleSet = new Set();
            const byId = new Map();
            list.forEach(n => {
                if (n && n.id) byId.set(n.id, n);
            });

            for (let i = 0; i < list.length; i++) {
                const node = list[i];
                if (!node || !node.id) continue;
                if (pinned.has(node.id) || node.running || node.pending > 0 || node.queued) {
                    visibleSet.add(node.id);
                    continue;
                }
                const rect = normalizeRect(getRect(node));
                if (rectsIntersect(rect, worldBox)) {
                    visibleSet.add(node.id);
                }
            }

            // Ensure group members and parent groups stay synchronized when either side is visible
            for (let i = 0; i < list.length; i++) {
                const node = list[i];
                if (!node || !node.id) continue;
                if (node.type === 'smart-group' && Array.isArray(node.items)) {
                    const anyMemberVisible = node.items.some(id => visibleSet.has(id));
                    if (visibleSet.has(node.id) || anyMemberVisible) {
                        visibleSet.add(node.id);
                        node.items.forEach(id => {
                            if (byId.has(id)) visibleSet.add(id);
                        });
                    }
                }
            }

            return list.filter(n => n && visibleSet.has(n.id));
        },

        computeLodTier(scale) {
            const s = Number(scale);
            if (!Number.isFinite(s) || s <= 0) return 'mid';
            if (s < 0.28) return 'far';
            if (s < 0.86) return 'mid';
            return 'near';
        },

        selectNodesWithKeepAlive(nodes, getRect, viewport, viewWidth, viewHeight, options = {}) {
            const list = Array.isArray(nodes) ? nodes : [];
            const overscanScreenPx = Math.max(200, Number(options.overscanScreenPx) || 920);
            const virtualizeThreshold = Math.max(1, Number(options.virtualizeThreshold) || 48);
            const maxKeepAliveDom = Math.max(1, Number(options.maxKeepAliveDom) || 160);
            const pinned = options.pinnedIds instanceof Set ? options.pinnedIds : new Set(options.pinnedIds || []);
            const lruMap = options.mountedLruMap instanceof Map ? options.mountedLruMap : null;
            const mutateLru = options.mutateLru !== false;
            const tick = Math.max(1, Number(options.tick) || 1);

            const lodTier = this.computeLodTier(viewport?.scale);
            const coreBox = this.computeWorldViewport(viewport, viewWidth, viewHeight, 40);
            const overscanBox = this.computeWorldViewport(viewport, viewWidth, viewHeight, overscanScreenPx);
            const viewCenterX = coreBox.x + coreBox.width / 2;
            const viewCenterY = coreBox.y + coreBox.height / 2;

            const coreVisibleIds = new Set();
            const byId = new Map();
            const rectById = new Map();
            const groupByMember = new Map();

            for (let i = 0; i < list.length; i++) {
                const node = list[i];
                if (!node || !node.id) continue;
                byId.set(node.id, node);
                const rect = normalizeRect(getRect(node));
                rectById.set(node.id, rect);
                if (rectsIntersect(rect, coreBox)) {
                    coreVisibleIds.add(node.id);
                }
                if (node.type === 'smart-group' && Array.isArray(node.items)) {
                    node.items.forEach(mid => {
                        if (mid) groupByMember.set(mid, node.id);
                    });
                }
            }

            if (list.length <= virtualizeThreshold) {
                if (lruMap && mutateLru) {
                    list.forEach(n => {
                        if (n?.id) lruMap.set(n.id, tick);
                    });
                    for (const id of [...lruMap.keys()]) {
                        if (!byId.has(id)) lruMap.delete(id);
                    }
                }
                return { mountedNodes: list.slice(), coreVisibleIds, lodTier };
            }

            const mustMountSet = new Set();
            for (let i = 0; i < list.length; i++) {
                const node = list[i];
                if (!node || !node.id) continue;
                const rect = rectById.get(node.id);
                if (pinned.has(node.id) || node.running || node.pending > 0 || node.queued || (rect && rectsIntersect(rect, overscanBox))) {
                    mustMountSet.add(node.id);
                }
            }

            const enforceGroupAtomicity = targetSet => {
                for (let i = 0; i < list.length; i++) {
                    const node = list[i];
                    if (!node || !node.id) continue;
                    if (node.type === 'smart-group' && Array.isArray(node.items)) {
                        const anyMember = node.items.some(id => targetSet.has(id));
                        if (targetSet.has(node.id) || anyMember) {
                            targetSet.add(node.id);
                            node.items.forEach(id => {
                                if (byId.has(id)) targetSet.add(id);
                            });
                        }
                    }
                }
            };
            enforceGroupAtomicity(mustMountSet);

            const keepSet = new Set(mustMountSet);
            if (lruMap) {
                const warmCandidates = [];
                lruMap.forEach((lastTick, id) => {
                    if (keepSet.has(id) || !byId.has(id)) return;
                    const rect = rectById.get(id);
                    const cx = rect ? rect.x + rect.width / 2 : 0;
                    const cy = rect ? rect.y + rect.height / 2 : 0;
                    const distSq = (cx - viewCenterX) * (cx - viewCenterX) + (cy - viewCenterY) * (cy - viewCenterY);
                    warmCandidates.push({ id, lastTick: Number(lastTick) || 0, distSq });
                });
                warmCandidates.sort((a, b) => {
                    if (b.lastTick !== a.lastTick) return b.lastTick - a.lastTick;
                    return a.distSq - b.distSq;
                });
                const spareQuota = Math.max(0, maxKeepAliveDom - keepSet.size);
                for (let i = 0; i < warmCandidates.length && i < spareQuota; i++) {
                    const cid = warmCandidates[i].id;
                    keepSet.add(cid);
                    const parentGid = groupByMember.get(cid);
                    if (parentGid && byId.has(parentGid)) {
                        keepSet.add(parentGid);
                    }
                }
                enforceGroupAtomicity(keepSet);

                if (mutateLru) {
                    mustMountSet.forEach(id => lruMap.set(id, tick));
                    for (const id of [...lruMap.keys()]) {
                        if (!byId.has(id) || !keepSet.has(id)) {
                            lruMap.delete(id);
                        }
                    }
                }
            }

            return {
                mountedNodes: list.filter(n => n && keepSet.has(n.id)),
                coreVisibleIds,
                lodTier
            };
        },

        filterVisibleConnections(items, nodeMap, getRect, worldBox, pinnedIds = null, threshold = 80) {
            const list = Array.isArray(items) ? items : [];
            if (list.length <= threshold || !worldBox) {
                return list.slice();
            }
            const pinned = pinnedIds instanceof Set ? pinnedIds : new Set(pinnedIds || []);
            return list.filter(item => {
                if (!item) return false;
                if (pinned.has(item.from) || pinned.has(item.toId)) return true;
                const fn = nodeMap.get(item.from);
                const tn = nodeMap.get(item.toId);
                if (!fn || !tn) return false;
                const fr = normalizeRect(getRect(fn));
                const tr = normalizeRect(getRect(tn));
                const minX = Math.min(fr.x, tr.x);
                const minY = Math.min(fr.y, tr.y);
                const maxX = Math.max(fr.x + fr.width, tr.x + tr.width);
                const maxY = Math.max(fr.y + fr.height, tr.y + tr.height);
                const bbox = { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
                return rectsIntersect(bbox, worldBox);
            });
        }
    };

    /* ==================== 2. Diff Undo / Redo Manager ==================== */
    function cloneJson(value) {
        return JSON.parse(JSON.stringify(value));
    }

    class DiffUndoManager {
        constructor(limit = 50) {
            this.limit = Math.max(5, Number(limit) || 50);
            this.undoStack = [];
            this.redoStack = [];
        }

        clear() {
            this.undoStack = [];
            this.redoStack = [];
        }

        canUndo() {
            return this.undoStack.length > 0;
        }

        canRedo() {
            return this.redoStack.length > 0;
        }

        captureState(state) {
            const nodeSnapshots = new Map();
            const order = [];
            (state?.nodes || []).forEach(n => {
                if (!n || !n.id) return;
                order.push(n.id);
                nodeSnapshots.set(n.id, JSON.stringify(n));
            });
            return {
                nodeSnapshots,
                order,
                connectionsJson: JSON.stringify(state?.connections || []),
                selectedId: String(state?.selectedId || ''),
                selectedIds: Array.isArray(state?.selectedIds) ? state.selectedIds.slice() : [],
                selectedImage: state?.selectedImage ? { ...state.selectedImage } : { nodeId: '', index: -1 }
            };
        }

        pushTransition(beforeCaptured, afterState) {
            if (!beforeCaptured) return false;
            const afterCaptured = this.captureState(afterState);
            const upsertedBefore = [];
            const upsertedAfter = [];
            const deletedBefore = [];
            const deletedAfter = [];

            const allIds = new Set([...beforeCaptured.nodeSnapshots.keys(), ...afterCaptured.nodeSnapshots.keys()]);
            allIds.forEach(id => {
                const bStr = beforeCaptured.nodeSnapshots.get(id);
                const aStr = afterCaptured.nodeSnapshots.get(id);
                if (bStr === aStr) return;
                if (bStr === undefined && aStr !== undefined) {
                    deletedBefore.push(id);
                    upsertedAfter.push(JSON.parse(aStr));
                } else if (bStr !== undefined && aStr === undefined) {
                    upsertedBefore.push(JSON.parse(bStr));
                    deletedAfter.push(id);
                } else {
                    upsertedBefore.push(JSON.parse(bStr));
                    upsertedAfter.push(JSON.parse(aStr));
                }
            });

            const orderChanged = JSON.stringify(beforeCaptured.order) !== JSON.stringify(afterCaptured.order);
            const connsChanged = beforeCaptured.connectionsJson !== afterCaptured.connectionsJson;
            if (!upsertedBefore.length && !upsertedAfter.length && !deletedBefore.length && !deletedAfter.length && !orderChanged && !connsChanged) {
                return false;
            }

            const entry = {
                upsertedBefore,
                deletedBefore,
                upsertedAfter,
                deletedAfter,
                beforeOrder: orderChanged ? beforeCaptured.order.slice() : null,
                afterOrder: orderChanged ? afterCaptured.order.slice() : null,
                beforeConns: connsChanged ? JSON.parse(beforeCaptured.connectionsJson) : null,
                afterConns: connsChanged ? JSON.parse(afterCaptured.connectionsJson) : null,
                beforeSel: {
                    selectedId: beforeCaptured.selectedId,
                    selectedIds: beforeCaptured.selectedIds.slice(),
                    selectedImage: { ...beforeCaptured.selectedImage }
                },
                afterSel: {
                    selectedId: afterCaptured.selectedId,
                    selectedIds: afterCaptured.selectedIds.slice(),
                    selectedImage: { ...afterCaptured.selectedImage }
                }
            };
            this.undoStack.push(entry);
            if (this.undoStack.length > this.limit) this.undoStack.shift();
            this.redoStack = [];
            return true;
        }

        _applyPatch(currentState, patch) {
            const nodeMap = new Map();
            const currentOrder = [];
            (currentState?.nodes || []).forEach(n => {
                if (n && n.id) {
                    nodeMap.set(n.id, n);
                    currentOrder.push(n.id);
                }
            });

            (patch.deletes || []).forEach(id => nodeMap.delete(id));
            (patch.upserts || []).forEach(raw => {
                if (!raw || !raw.id) return;
                nodeMap.set(raw.id, cloneJson(raw));
            });

            let nextNodes;
            if (Array.isArray(patch.order)) {
                const seen = new Set();
                nextNodes = [];
                patch.order.forEach(id => {
                    const item = nodeMap.get(id);
                    if (item && !seen.has(id)) {
                        seen.add(id);
                        nextNodes.push(item);
                    }
                });
                nodeMap.forEach((item, id) => {
                    if (!seen.has(id)) nextNodes.push(item);
                });
            } else {
                const seen = new Set();
                nextNodes = [];
                currentOrder.forEach(id => {
                    const item = nodeMap.get(id);
                    if (item && !seen.has(id)) {
                        seen.add(id);
                        nextNodes.push(item);
                    }
                });
                nodeMap.forEach((item, id) => {
                    if (!seen.has(id)) nextNodes.push(item);
                });
            }

            return {
                nodes: nextNodes,
                connections: patch.connections !== null ? cloneJson(patch.connections) : (currentState?.connections || []),
                selectedId: patch.selection?.selectedId || '',
                selectedIds: Array.isArray(patch.selection?.selectedIds) ? patch.selection.selectedIds.slice() : [],
                selectedImage: patch.selection?.selectedImage ? { ...patch.selection.selectedImage } : { nodeId: '', index: -1 }
            };
        }

        undo(currentState) {
            if (!this.undoStack.length) return null;
            const entry = this.undoStack.pop();
            this.redoStack.push(entry);
            return this._applyPatch(currentState, {
                upserts: entry.upsertedBefore,
                deletes: entry.deletedBefore,
                order: entry.beforeOrder,
                connections: entry.beforeConns,
                selection: entry.beforeSel
            });
        }

        redo(currentState) {
            if (!this.redoStack.length) return null;
            const entry = this.redoStack.pop();
            this.undoStack.push(entry);
            return this._applyPatch(currentState, {
                upserts: entry.upsertedAfter,
                deletes: entry.deletedAfter,
                order: entry.afterOrder,
                connections: entry.afterConns,
                selection: entry.afterSel
            });
        }
    }

    /* ==================== 3. Incremental Sync Tracker ==================== */
    class IncrementalSyncTracker {
        constructor() {
            this.reset();
        }

        reset() {
            this.hasBaseline = false;
            this.nodeStrings = new Map();
            this.nodeOrder = [];
            this.nodeOrderStr = '[]';
            this.connectionsStr = '';
            this.viewportStr = '';
            this.settingsStr = '';
            this.title = '';
            this.icon = '';
            this.logsStr = '';
            this.logsCount = 0;
            this._lastSnapshot = null;
        }

        setBaseline(corePayload, snapshot=null) {
            if (snapshot && snapshot.nodeStrings instanceof Map) {
                this.nodeStrings = new Map(snapshot.nodeStrings);
                this.nodeOrder = Array.isArray(snapshot.nodeOrder) ? snapshot.nodeOrder.slice() : [];
                this.nodeOrderStr = snapshot.nodeOrderStr || JSON.stringify(this.nodeOrder);
                this.connectionsStr = snapshot.connectionsStr ?? JSON.stringify(corePayload?.connections || []);
                this.viewportStr = snapshot.viewportStr ?? JSON.stringify(corePayload?.viewport || { x: 0, y: 0, scale: 1 });
                this.settingsStr = snapshot.settingsStr ?? JSON.stringify(corePayload?.settings || {});
                this.title = String(snapshot.title ?? corePayload?.title ?? '');
                this.icon = String(snapshot.icon ?? corePayload?.icon ?? '');
                this.logsCount = Number(snapshot.logsCount ?? 0);
                this.logsStr = snapshot.logsStr ?? '[]';
                this._lastSnapshot = null;
                this.hasBaseline = true;
                return;
            }
            this.nodeStrings = new Map();
            this.nodeOrder = [];
            (corePayload?.nodes || []).forEach(n => {
                if (!n || !n.id) return;
                this.nodeOrder.push(n.id);
                this.nodeStrings.set(n.id, JSON.stringify(n));
            });
            this.nodeOrderStr = JSON.stringify(this.nodeOrder);
            this.connectionsStr = JSON.stringify(corePayload?.connections || []);
            this.viewportStr = JSON.stringify(corePayload?.viewport || { x: 0, y: 0, scale: 1 });
            this.settingsStr = JSON.stringify(corePayload?.settings || {});
            this.title = String(corePayload?.title || '');
            this.icon = String(corePayload?.icon || '');
            const logs = Array.isArray(corePayload?.logs) ? corePayload.logs : [];
            this.logsCount = logs.length;
            this.logsStr = JSON.stringify(logs);
            this._lastSnapshot = null;
            this.hasBaseline = true;
        }

        setViewportBaseline(viewport) {
            if (!this.hasBaseline) return;
            this.viewportStr = JSON.stringify(viewport || { x: 0, y: 0, scale: 1 });
        }

        computeDelta(corePayload) {
            if (!this.hasBaseline) {
                return { mode: 'put', body: corePayload };
            }

            const curNodes = Array.isArray(corePayload?.nodes) ? corePayload.nodes : [];
            const curMap = new Map();
            const curOrder = [];
            const upsertNodes = [];

            curNodes.forEach(n => {
                if (!n || !n.id) return;
                curOrder.push(n.id);
                const s = JSON.stringify(n);
                curMap.set(n.id, s);
                if (this.nodeStrings.get(n.id) !== s) {
                    upsertNodes.push(n);
                }
            });

            const deleteNodeIds = [];
            this.nodeStrings.forEach((_, id) => {
                if (!curMap.has(id)) deleteNodeIds.push(id);
            });

            const patchBody = {};
            let hasChanges = false;

            if (upsertNodes.length) {
                patchBody.upsert_nodes = upsertNodes;
                hasChanges = true;
            }
            if (deleteNodeIds.length) {
                patchBody.delete_node_ids = deleteNodeIds;
                hasChanges = true;
            }
            const curOrderStr = JSON.stringify(curOrder);
            if (curOrderStr !== this.nodeOrderStr) {
                patchBody.node_order = curOrder;
                hasChanges = true;
            }

            const curConnsStr = JSON.stringify(corePayload?.connections || []);
            if (curConnsStr !== this.connectionsStr) {
                patchBody.connections = corePayload?.connections || [];
                hasChanges = true;
            }

            const curViewportStr = JSON.stringify(corePayload?.viewport || { x: 0, y: 0, scale: 1 });
            if (curViewportStr !== this.viewportStr) {
                patchBody.viewport = corePayload?.viewport || { x: 0, y: 0, scale: 1 };
                hasChanges = true;
            }

            const curSettingsStr = JSON.stringify(corePayload?.settings || {});
            if (curSettingsStr !== this.settingsStr) {
                patchBody.settings = corePayload?.settings || {};
                hasChanges = true;
            }

            const curTitle = String(corePayload?.title || '');
            if (curTitle !== this.title) {
                patchBody.title = curTitle;
                hasChanges = true;
            }

            const curIcon = String(corePayload?.icon || '');
            if (curIcon !== this.icon) {
                patchBody.icon = curIcon;
                hasChanges = true;
            }

            const curLogs = Array.isArray(corePayload?.logs) ? corePayload.logs : [];
            const curLogsStr = JSON.stringify(curLogs);
            if (curLogsStr !== this.logsStr) {
                // Only emit tail-only append_logs when the exact baseline prefix sits at [0..logsCount)
                // Prepended logs (newest-first, e.g. addSmartGenerationLog) must send full patchBody.logs.
                const canCheckAppend = curLogs.length > this.logsCount && this.logsCount > 0 && curLogs.length < 500;
                const matchesBaselinePrefix = canCheckAppend && JSON.stringify(curLogs.slice(0, this.logsCount)) === this.logsStr;
                if (matchesBaselinePrefix) {
                    patchBody.append_logs = curLogs.slice(this.logsCount);
                } else {
                    patchBody.logs = curLogs;
                }
                hasChanges = true;
            }

            this._lastSnapshot = {
                nodeStrings: curMap,
                nodeOrder: curOrder,
                nodeOrderStr: curOrderStr,
                connectionsStr: curConnsStr,
                viewportStr: curViewportStr,
                settingsStr: curSettingsStr,
                title: curTitle,
                icon: curIcon,
                logsCount: curLogs.length,
                logsStr: curLogsStr,
            };

            if (!hasChanges) {
                return { mode: 'noop', body: null };
            }

            // If nearly every node changed and the canvas is small, PUT is fine too, otherwise PATCH wins.
            if (curNodes.length > 0 && upsertNodes.length >= curNodes.length && deleteNodeIds.length > 0 && curNodes.length <= 6) {
                return { mode: 'put', body: corePayload };
            }
            return { mode: 'patch', body: patchBody };
        }
    }

    /* ==================== 4. Topology Arrange, Alignment & Smart Snap Engine ==================== */
    function partitionComponentsAndIsolated(list, nodeMap, rectMap, undirected) {
        const visited = new Set();
        const connectedComponents = [];
        const isolatedNodes = [];

        list.forEach(n => {
            if (visited.has(n.id)) return;
            if (undirected.get(n.id).size === 0) {
                visited.add(n.id);
                isolatedNodes.push(n);
                return;
            }
            const comp = [];
            const q = [n.id];
            visited.add(n.id);
            while (q.length) {
                const cur = q.shift();
                comp.push(nodeMap.get(cur));
                undirected.get(cur).forEach(nb => {
                    if (!visited.has(nb)) {
                        visited.add(nb);
                        q.push(nb);
                    }
                });
            }
            if (comp.length < 2) {
                isolatedNodes.push(...comp);
            } else {
                connectedComponents.push(comp);
            }
        });

        connectedComponents.sort((a, b) => {
            const ay = Math.min(...a.map(n => rectMap.get(n.id).y));
            const by = Math.min(...b.map(n => rectMap.get(n.id).y));
            const ayBand = Math.round(ay / 100);
            const byBand = Math.round(by / 100);
            if (ayBand !== byBand) return ayBand - byBand;
            const ax = Math.min(...a.map(n => rectMap.get(n.id).x));
            const bx = Math.min(...b.map(n => rectMap.get(n.id).x));
            if (Math.abs(ax - bx) > 10) return ax - bx;
            return String(a[0].id).localeCompare(String(b[0].id));
        });

        return { connectedComponents, isolatedNodes };
    }

    function analyzeComponentStages(comp, rectMap, outAdj, inAdj) {
        const compIds = new Set(comp.map(n => n.id));
        const compOut = new Map(comp.map(n => [n.id, []]));
        const compIn = new Map(comp.map(n => [n.id, []]));

        const roots = comp
            .filter(n => inAdj.get(n.id).filter(p => compIds.has(p)).length === 0)
            .sort((a, b) => {
                const ra = rectMap.get(a.id);
                const rb = rectMap.get(b.id);
                return ra.x - rb.x || ra.y - rb.y || String(a.id).localeCompare(String(b.id));
            });
        const orderedStarts = [
            ...roots,
            ...comp.slice().sort((a, b) => {
                const ra = rectMap.get(a.id);
                const rb = rectMap.get(b.id);
                return ra.x - rb.x || ra.y - rb.y || String(a.id).localeCompare(String(b.id));
            })
        ];

        const dfsState = new Map();
        const dagEdges = [];
        const visit = u => {
            dfsState.set(u, 1);
            const outs = (outAdj.get(u) || [])
                .filter(v => compIds.has(v))
                .sort((a, b) => rectMap.get(a).y - rectMap.get(b).y || rectMap.get(a).x - rectMap.get(b).x || String(a).localeCompare(String(b)));
            outs.forEach(v => {
                const st = dfsState.get(v) || 0;
                if (st === 1) return;
                dagEdges.push([u, v]);
                if (st === 0) visit(v);
            });
            dfsState.set(u, 2);
        };
        orderedStarts.forEach(n => {
            if (!dfsState.get(n.id)) visit(n.id);
        });

        dagEdges.forEach(([u, v]) => {
            if (!compOut.get(u).includes(v)) compOut.get(u).push(v);
            if (!compIn.get(v).includes(u)) compIn.get(v).push(u);
        });

        const indeg = new Map(comp.map(n => [n.id, compIn.get(n.id).length]));
        const rawStage = new Map(comp.map(n => [n.id, 0]));
        const q = comp.filter(n => indeg.get(n.id) === 0).map(n => n.id);
        while (q.length) {
            const u = q.shift();
            compOut.get(u).forEach(v => {
                rawStage.set(v, Math.max(rawStage.get(v), rawStage.get(u) + 1));
                indeg.set(v, indeg.get(v) - 1);
                if (indeg.get(v) === 0) q.push(v);
            });
        }

        // Auxiliary Input Pull-Up:
        // Reference/prompt inputs injected late (only targeting stage >= 2) sit directly before
        // their earliest consumer (minChildStage - 1) instead of creating long cross-stage wires from Stage 0.
        comp.forEach(n => {
            const ins = compIn.get(n.id) || [];
            const outs = compOut.get(n.id) || [];
            if (ins.length === 0 && outs.length > 0) {
                const minChildStage = Math.min(...outs.map(v => rawStage.get(v) || 0));
                if (minChildStage >= 2) {
                    rawStage.set(n.id, minChildStage - 1);
                }
            }
        });

        // Re-compress stage indices to contiguous 0 .. S-1
        const uniqueStages = [...new Set([...rawStage.values()])].sort((a, b) => a - b);
        const stageRemap = new Map(uniqueStages.map((s, idx) => [s, idx]));
        const stageMap = new Map();
        comp.forEach(n => {
            stageMap.set(n.id, stageRemap.get(rawStage.get(n.id) || 0) || 0);
        });

        return { stageMap, compOut, compIn, stageCount: Math.max(1, uniqueStages.length) };
    }

    function chooseStageSubCols(count, stageIdx, totalStages, maxStageSubCols) {
        if (count <= 1) return 1;
        if (count === 2) return (stageIdx === 0 && totalStages > 1) ? 1 : 2;
        if (count <= 4) return 2;
        if (count <= 6) return Math.min(3, maxStageSubCols);
        return Math.min(4, maxStageSubCols);
    }

    function rectOverlapArea(a, b) {
        const ox = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
        if (ox <= 0) return 0;
        const oy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
        return ox * oy;
    }

    function packIsolatedGridPlacements(isolatedNodes, rectMap, startX, startY, preferredPerRow, colGap, rowGap) {
        if (!isolatedNodes.length) return [];
        const sorted = isolatedNodes.slice().sort((a, b) => {
            const ra = rectMap.get(a.id);
            const rb = rectMap.get(b.id);
            const ayBand = Math.round(ra.y / 80);
            const byBand = Math.round(rb.y / 80);
            if (ayBand !== byBand) return ayBand - byBand;
            if (Math.abs(ra.x - rb.x) > 10) return ra.x - rb.x;
            return String(a.id).localeCompare(String(b.id));
        });

        const rows = [];
        for (let i = 0; i < sorted.length; i += preferredPerRow) {
            rows.push(sorted.slice(i, i + preferredPerRow));
        }

        const widthsSorted = sorted.map(n => rectMap.get(n.id).width).sort((a, b) => a - b);
        const medianW = widthsSorted[Math.floor(widthsSorted.length / 2)] || 220;
        const hasUltraWide = widthsSorted.some(w => w > medianW * 1.75);

        const placements = [];
        let curY = startY;

        if (!hasUltraWide) {
            const maxCols = Math.max(1, ...rows.map(r => r.length));
            const colW = new Array(maxCols).fill(0);
            rows.forEach(row => {
                row.forEach((n, c) => {
                    colW[c] = Math.max(colW[c], rectMap.get(n.id).width);
                });
            });
            const colX = [];
            let accX = startX;
            for (let c = 0; c < maxCols; c++) {
                colX[c] = accX;
                accX += colW[c] + colGap;
            }
            rows.forEach(row => {
                const rowH = Math.max(...row.map(n => rectMap.get(n.id).height));
                row.forEach((n, c) => {
                    const r = rectMap.get(n.id);
                    placements.push({
                        id: n.id,
                        x: Math.round(colX[c] + (colW[c] - r.width) / 2),
                        y: Math.round(curY),
                        stage: -1,
                        compIdx: -1,
                        bandIdx: 0
                    });
                });
                curY += rowH + rowGap;
            });
        } else {
            rows.forEach(row => {
                let curX = startX;
                const rowH = Math.max(...row.map(n => rectMap.get(n.id).height));
                row.forEach(n => {
                    const r = rectMap.get(n.id);
                    placements.push({
                        id: n.id,
                        x: Math.round(curX),
                        y: Math.round(curY),
                        stage: -1,
                        compIdx: -1,
                        bandIdx: 0
                    });
                    curX += r.width + colGap;
                });
                curY += rowH + rowGap;
            });
        }
        return placements;
    }

    const GraphLayoutAndAlignEngine = {
        computeIterationLayout(selectedNodes, connections, getRect, options = {}) {
            const list = (selectedNodes || []).filter(n => n && n.id);
            if (list.length < 2) {
                return { placements: [], lanes: [], nodeStageInfo: new Map() };
            }

            const preferredMaxCols = Math.max(2, Math.min(10, Math.round(Number(options.preferredPerRow ?? options.preferredMaxCols) || 8)));
            const hardMaxCols = Math.max(preferredMaxCols, Math.min(10, Math.round(Number(options.maxPerRow ?? options.hardMaxCols) || 10)));
            const strictPerRow = Boolean(options.strictPerRow);
            const maxStageSubCols = Math.max(2, Math.min(4, Math.round(Number(options.maxStageSubCols) || 4)));

            const intraColGap = Math.max(20, Number(options.gridGapX ?? options.intraColGap) || 32);
            const intraRowGap = Math.max(20, Number(options.gridGapY ?? options.intraRowGap) || 36);
            const stageGapX = Math.max(64, Number(options.stageGapX) || 108);
            const bandGapY = Math.max(72, Number(options.bandGapY) || 104);
            const laneGapX = Math.max(96, Number(options.laneGapX) || 156);
            const laneGapY = Math.max(96, Number(options.laneGapY) || 168);
            const bandIndentX = Math.max(0, Number(options.bandIndentX ?? 44));

            const idSet = new Set(list.map(n => n.id));
            const nodeMap = new Map(list.map(n => [n.id, n]));
            const rectMap = new Map(list.map(n => [n.id, normalizeRect(getRect(n))]));

            const startX = Math.min(...[...rectMap.values()].map(r => r.x));
            const startY = Math.min(...[...rectMap.values()].map(r => r.y));

            if (strictPerRow) {
                const placements = packIsolatedGridPlacements(list, rectMap, startX, startY, preferredMaxCols, intraColGap, intraRowGap);
                return { placements, lanes: [], nodeStageInfo: new Map() };
            }

            const outAdj = new Map(list.map(n => [n.id, []]));
            const inAdj = new Map(list.map(n => [n.id, []]));
            const undirected = new Map(list.map(n => [n.id, new Set()]));
            const seenEdge = new Set();
            (connections || []).forEach(c => {
                if (!c || !idSet.has(c.from) || !idSet.has(c.to) || c.from === c.to) return;
                const ek = `${c.from}->${c.to}`;
                if (seenEdge.has(ek)) return;
                seenEdge.add(ek);
                outAdj.get(c.from).push(c.to);
                inAdj.get(c.to).push(c.from);
                undirected.get(c.from).add(c.to);
                undirected.get(c.to).add(c.from);
            });

            const { connectedComponents, isolatedNodes } = partitionComponentsAndIsolated(list, nodeMap, rectMap, undirected);
            const nodeStageInfo = new Map();

            // Build local storyboard blocks for each connected component
            const laneBlocks = connectedComponents.map((comp, compIdx) => {
                const { stageMap, compOut, compIn, stageCount } = analyzeComponentStages(comp, rectMap, outAdj, inAdj);

                const stageBuckets = Array.from({ length: stageCount }, () => []);
                comp.forEach(n => {
                    const st = stageMap.get(n.id) || 0;
                    stageBuckets[st].push(n);
                    nodeStageInfo.set(n.id, {
                        stage: st,
                        compIdx,
                        stageLabel: st === 0 ? '源' : `R${st}`,
                        isRoot: (compIn.get(n.id) || []).length === 0,
                        hasChildren: (compOut.get(n.id) || []).length > 0
                    });
                });

                // Sort nodes inside each stage cleanly by upstream order + lineage branch affinity
                const prevStageOrder = new Map();
                const stageObjs = [];

                for (let s = 0; s < stageCount; s++) {
                    const bucket = stageBuckets[s];
                    if (s === 0) {
                        bucket.sort((a, b) => {
                            const ra = rectMap.get(a.id);
                            const rb = rectMap.get(b.id);
                            if (Math.abs(ra.y - rb.y) > 28) return ra.y - rb.y;
                            if (Math.abs(ra.x - rb.x) > 16) return ra.x - rb.x;
                            return String(a.id).localeCompare(String(b.id));
                        });
                    } else {
                        const parentAvg = new Map();
                        bucket.forEach(n => {
                            const parents = (compIn.get(n.id) || []).filter(p => prevStageOrder.has(p));
                            const avg = parents.length
                                ? parents.reduce((sum, p) => sum + prevStageOrder.get(p), 0) / parents.length
                                : Infinity;
                            parentAvg.set(n.id, avg);
                        });
                        bucket.sort((a, b) => {
                            const pa = parentAvg.get(a.id);
                            const pb = parentAvg.get(b.id);
                            if (pa !== pb) {
                                if (!Number.isFinite(pa)) return 1;
                                if (!Number.isFinite(pb)) return -1;
                                if (Math.abs(pa - pb) > 0.01) return pa - pb;
                            }
                            const lra = Number.isFinite(Number(a.loopRoundIndex)) ? Number(a.loopRoundIndex) : Infinity;
                            const lrb = Number.isFinite(Number(b.loopRoundIndex)) ? Number(b.loopRoundIndex) : Infinity;
                            if (lra !== lrb) return lra - lrb;
                            const lsa = Number.isFinite(Number(a.loopSlotIndex)) ? Number(a.loopSlotIndex) : Infinity;
                            const lsb = Number.isFinite(Number(b.loopSlotIndex)) ? Number(b.loopSlotIndex) : Infinity;
                            if (lsa !== lsb) return lsa - lsb;
                            const ha = (compOut.get(a.id) || []).length > 0 ? 1 : 0;
                            const hb = (compOut.get(b.id) || []).length > 0 ? 1 : 0;
                            if (ha !== hb) return ha - hb;
                            const ra = rectMap.get(a.id);
                            const rb = rectMap.get(b.id);
                            if (Math.abs(ra.y - rb.y) > 24) return ra.y - rb.y;
                            if (Math.abs(ra.x - rb.x) > 12) return ra.x - rb.x;
                            return String(a.id).localeCompare(String(b.id));
                        });
                    }

                    bucket.forEach((n, idx) => prevStageOrder.set(n.id, idx));

                    const cols = chooseStageSubCols(bucket.length, s, stageCount, maxStageSubCols);
                    const subRows = Math.ceil(bucket.length / cols);
                    const colW = new Array(cols).fill(0);
                    const rowH = new Array(subRows).fill(0);
                    const cells = bucket.map((n, idx) => {
                        const r = rectMap.get(n.id);
                        const c = idx % cols;
                        const row = Math.floor(idx / cols);
                        colW[c] = Math.max(colW[c], r.width);
                        rowH[row] = Math.max(rowH[row], r.height);
                        return { node: n, rect: r, col: c, row };
                    });
                    const colX = [];
                    let sx = 0;
                    for (let c = 0; c < cols; c++) {
                        colX[c] = sx;
                        sx += colW[c] + (c < cols - 1 ? intraColGap : 0);
                    }
                    const rowY = [];
                    let sy = 0;
                    for (let rIdx = 0; rIdx < subRows; rIdx++) {
                        rowY[rIdx] = sy;
                        sy += rowH[rIdx] + (rIdx < subRows - 1 ? intraRowGap : 0);
                    }
                    const stageW = Math.max(0, sx);
                    const stageH = Math.max(0, sy);

                    stageObjs.push({
                        stage: s,
                        nodes: bucket,
                        cells,
                        cols,
                        subRows,
                        colW,
                        colX,
                        rowY,
                        width: stageW,
                        height: stageH
                    });
                }

                // Partition stages into horizontal storyboard bands (default <= 8 cols, hard cap <= 10 for final tail stage)
                const bands = [];
                let curBand = [];
                let usedCols = 0;
                for (let s = 0; s < stageObjs.length; s++) {
                    const stObj = stageObjs[s];
                    const isLastStage = s === stageObjs.length - 1;
                    const nextCols = usedCols + stObj.cols;
                    if (curBand.length > 0 && nextCols > preferredMaxCols) {
                        const allowTailFit = isLastStage && nextCols <= hardMaxCols;
                        if (!allowTailFit) {
                            bands.push({ stages: curBand, totalCols: usedCols });
                            curBand = [];
                            usedCols = 0;
                        }
                    }
                    curBand.push(stObj);
                    usedCols += stObj.cols;
                }
                if (curBand.length) {
                    bands.push({ stages: curBand, totalCols: usedCols });
                }

                // Compute local positions within each band and across bands inside this lane
                const localPlacements = new Map();
                let localY = 0;
                let maxLocalRight = 0;
                let totalColsMax = 0;

                bands.forEach((band, bandIdx) => {
                    const bandH = Math.max(1, ...band.stages.map(st => st.height));
                    let curX = bandIdx > 0 ? bandIndentX : 0;
                    totalColsMax = Math.max(totalColsMax, band.totalCols);

                    band.stages.forEach((stObj, stPosInBand) => {
                        let offsetY = 0;
                        if (stPosInBand === 0) {
                            offsetY = stObj.height < bandH ? Math.min(Math.round((bandH - stObj.height) / 2), 96) : 0;
                        } else {
                            // Align stage vertical center with the average vertical center of already-placed parents in this band
                            const bandStageSet = new Set(band.stages.slice(0, stPosInBand).map(x => x.stage));
                            const parentCenters = [];
                            stObj.nodes.forEach(n => {
                                (compIn.get(n.id) || []).forEach(pid => {
                                    if (!bandStageSet.has(stageMap.get(pid))) return;
                                    const pos = localPlacements.get(pid);
                                    const pr = rectMap.get(pid);
                                    if (pos && pr) {
                                        parentCenters.push(pos.y + pr.height / 2);
                                    }
                                });
                            });
                            if (parentCenters.length) {
                                const avgCenter = parentCenters.reduce((a, b) => a + b, 0) / parentCenters.length;
                                const rawTop = avgCenter - localY - stObj.height / 2;
                                offsetY = Math.max(0, Math.min(bandH - stObj.height, Math.round(rawTop)));
                            } else {
                                offsetY = Math.round((bandH - stObj.height) / 2);
                            }
                        }

                        stObj.localX = curX;
                        stObj.localY = localY + offsetY;
                        stObj.bandIdx = bandIdx;

                        stObj.cells.forEach(cell => {
                            const nx = Math.round(curX + stObj.colX[cell.col] + (stObj.colW[cell.col] - cell.rect.width) / 2);
                            const ny = Math.round(localY + offsetY + stObj.rowY[cell.row]);
                            localPlacements.set(cell.node.id, {
                                id: cell.node.id,
                                x: nx,
                                y: ny,
                                stage: stObj.stage,
                                compIdx,
                                bandIdx
                            });
                        });

                        curX += stObj.width + stageGapX;
                    });

                    maxLocalRight = Math.max(maxLocalRight, curX - stageGapX);
                    localY += bandH + (bandIdx < bands.length - 1 ? bandGapY : 0);
                });

                return {
                    compIdx,
                    comp,
                    stageCount,
                    bands,
                    totalColsMax,
                    width: Math.max(1, maxLocalRight),
                    height: Math.max(1, localY),
                    localPlacements
                };
            });

            // Pack lane blocks onto horizontal shelves so small 2-3 node workflows sit side-by-side
            // while keeping shelf width <= preferredMaxCols columns and reserving full shelves for big iterations.
            const shelves = [];
            let curShelf = [];
            let curShelfCols = 0;

            laneBlocks.forEach(block => {
                const isSingleBand = block.bands.length === 1;
                const canShareShelf = isSingleBand && block.totalColsMax <= preferredMaxCols;
                if (curShelf.length > 0) {
                    const prevCanShare = curShelf.every(b => b.bands.length === 1);
                    if (!canShareShelf || !prevCanShare || curShelfCols + block.totalColsMax > preferredMaxCols) {
                        shelves.push(curShelf);
                        curShelf = [];
                        curShelfCols = 0;
                    }
                }
                curShelf.push(block);
                curShelfCols += block.totalColsMax;
                if (!canShareShelf) {
                    shelves.push(curShelf);
                    curShelf = [];
                    curShelfCols = 0;
                }
            });
            if (curShelf.length) {
                shelves.push(curShelf);
            }

            const placements = [];
            let curShelfY = startY;
            shelves.forEach(shelf => {
                let curShelfX = startX;
                const shelfH = Math.max(...shelf.map(b => b.height));
                shelf.forEach(block => {
                    block.localPlacements.forEach(p => {
                        placements.push({
                            id: p.id,
                            x: Math.round(curShelfX + p.x),
                            y: Math.round(curShelfY + p.y),
                            stage: p.stage,
                            compIdx: p.compIdx,
                            bandIdx: p.bandIdx
                        });
                    });
                    curShelfX += block.width + laneGapX;
                });
                curShelfY += shelfH + laneGapY;
            });

            if (isolatedNodes.length) {
                const isoStartY = laneBlocks.length ? curShelfY : startY;
                const isoPlacements = packIsolatedGridPlacements(
                    isolatedNodes,
                    rectMap,
                    startX,
                    isoStartY,
                    preferredMaxCols,
                    Math.max(44, intraColGap),
                    Math.max(52, intraRowGap)
                );
                placements.push(...isoPlacements);
            }

            return { placements, lanes: laneBlocks, nodeStageInfo };
        },

        arrangeNodes(selectedNodes, connections, getRect, options = {}) {
            return this.computeIterationLayout(selectedNodes, connections, getRect, options).placements;
        },

        buildLiveSwimlanes(nodes, connections, getRect, options = {}) {
            const list = (nodes || []).filter(n => n && n.id);
            if (list.length < 2) return { lanes: [], nodeStageInfo: new Map() };

            const resolveScopeId = typeof options.resolveScopeId === 'function'
                ? options.resolveScopeId
                : (id => id);
            const getTitle = typeof options.getTitle === 'function'
                ? options.getTitle
                : (n => n.title || '创作链路');

            const idSet = new Set(list.map(n => n.id));
            const nodeMap = new Map(list.map(n => [n.id, n]));
            const rectMap = new Map(list.map(n => [n.id, normalizeRect(getRect(n))]));

            const outAdj = new Map(list.map(n => [n.id, []]));
            const inAdj = new Map(list.map(n => [n.id, []]));
            const undirected = new Map(list.map(n => [n.id, new Set()]));
            const seenEdge = new Set();

            (connections || []).forEach(c => {
                if (!c) return;
                const from = resolveScopeId(c.from);
                const to = resolveScopeId(c.to);
                if (!idSet.has(from) || !idSet.has(to) || from === to) return;
                const ek = `${from}->${to}`;
                if (seenEdge.has(ek)) return;
                seenEdge.add(ek);
                outAdj.get(from).push(to);
                inAdj.get(to).push(from);
                undirected.get(from).add(to);
                undirected.get(to).add(from);
            });

            const { connectedComponents } = partitionComponentsAndIsolated(list, nodeMap, rectMap, undirected);
            const nodeStageInfo = new Map();
            const rawLanes = [];

            connectedComponents.forEach((comp, compIdx) => {
                const { stageMap, compOut, compIn, stageCount } = analyzeComponentStages(comp, rectMap, outAdj, inAdj);
                const compRects = comp.map(n => ({ node: n, rect: rectMap.get(n.id), stage: stageMap.get(n.id) || 0 }));

                const roots = comp.filter(n => (compIn.get(n.id) || []).length === 0)
                    .sort((a, b) => rectMap.get(a.id).x - rectMap.get(b.id).x || rectMap.get(a.id).y - rectMap.get(b.id).y);
                const titleSource = roots[0] || comp[0];
                const rawTitle = String(getTitle(titleSource) || '创作链路').trim() || '创作链路';

                comp.forEach(n => {
                    const st = stageMap.get(n.id) || 0;
                    nodeStageInfo.set(n.id, {
                        stage: st,
                        compIdx,
                        stageLabel: st === 0 ? '源' : `R${st}`,
                        isRoot: (compIn.get(n.id) || []).length === 0,
                        hasChildren: (compOut.get(n.id) || []).length > 0
                    });
                });

                const minX = Math.min(...compRects.map(r => r.rect.x));
                const minY = Math.min(...compRects.map(r => r.rect.y));
                const maxX = Math.max(...compRects.map(r => r.rect.x + r.rect.width));
                const maxY = Math.max(...compRects.map(r => r.rect.y + r.rect.height));

                const padX = 24;
                const padTop = 58;
                const padBottom = 22;
                const laneBox = {
                    x: Math.round(minX - padX),
                    y: Math.round(minY - padTop),
                    width: Math.round(maxX - minX + padX * 2),
                    height: Math.round(maxY - minY + padTop + padBottom)
                };

                // Group by vertical band inside component to separate storyboard bands cleanly,
                // then group each band's nodes by stage.
                const byStageOnly = new Map();
                compRects.forEach(item => {
                    if (!byStageOnly.has(item.stage)) byStageOnly.set(item.stage, []);
                    byStageOnly.get(item.stage).push(item);
                });

                const stageEntries = [...byStageOnly.entries()]
                    .sort((a, b) => a[0] - b[0])
                    .map(([st, items]) => {
                        const sx1 = Math.min(...items.map(i => i.rect.x));
                        const sy1 = Math.min(...items.map(i => i.rect.y));
                        const sx2 = Math.max(...items.map(i => i.rect.x + i.rect.width));
                        const sy2 = Math.max(...items.map(i => i.rect.y + i.rect.height));
                        return {
                            stage: st,
                            label: st === 0 ? '源输入' : `第 ${st} 轮`,
                            count: items.length,
                            hasStarred: items.some(i => Boolean(i.node.starred)),
                            x: Math.round(sx1 - 12),
                            y: Math.round(sy1 - 28),
                            width: Math.round(sx2 - sx1 + 24),
                            height: Math.round(sy2 - sy1 + 40)
                        };
                    });

                // Only display stage pills when stages are visually separated (not tangled on top of each other)
                let cleanStages = [];
                if (stageEntries.length >= 2) {
                    let overlapFound = false;
                    for (let i = 0; i < stageEntries.length && !overlapFound; i++) {
                        for (let j = i + 1; j < stageEntries.length; j++) {
                            const a = stageEntries[i];
                            const b = stageEntries[j];
                            const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
                            const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
                            if (ox > 18 && oy > 18) {
                                overlapFound = true;
                                break;
                            }
                        }
                    }
                    if (!overlapFound) cleanStages = stageEntries;
                }

                rawLanes.push({
                    compIdx,
                    title: rawTitle,
                    stageCount,
                    nodeCount: comp.length,
                    nodeIds: comp.map(n => n.id),
                    ...laneBox,
                    stages: cleanStages
                });
            });

            // Suppress overlapping lane backplates when user has not arranged tangled workflows yet
            const hiddenLaneIdx = new Set();
            for (let i = 0; i < rawLanes.length; i++) {
                for (let j = i + 1; j < rawLanes.length; j++) {
                    const a = rawLanes[i];
                    const b = rawLanes[j];
                    const area = rectOverlapArea(a, b);
                    if (area <= 0) continue;
                    const minArea = Math.min(a.width * a.height, b.width * b.height);
                    if (minArea > 0 && area / minArea > 0.38) {
                        hiddenLaneIdx.add(i);
                        hiddenLaneIdx.add(j);
                    }
                }
            }

            const lanes = rawLanes.filter((_, idx) => !hiddenLaneIdx.has(idx));
            return { lanes, nodeStageInfo };
        },

        computeNodeLineage(selectedIds, connections, options = {}) {
            const empty = {
                active: false,
                selectedSet: new Set(),
                ancestors: new Set(),
                descendants: new Set(),
                upstreamEdgeKeys: new Set(),
                downstreamEdgeKeys: new Set()
            };
            const list = Array.isArray(selectedIds) ? selectedIds.filter(Boolean) : [];
            if (!list.length) return empty;

            const resolveScopeId = typeof options.resolveScopeId === 'function'
                ? options.resolveScopeId
                : (id => id);
            const selectedSet = new Set(list.map(id => resolveScopeId(id)).filter(Boolean));
            if (!selectedSet.size) return empty;

            const outEdges = new Map();
            const inEdges = new Map();
            (connections || []).forEach(c => {
                if (!c) return;
                const u = resolveScopeId(c.from);
                const v = resolveScopeId(c.to);
                if (!u || !v || u === v) return;
                if (!outEdges.has(u)) outEdges.set(u, []);
                if (!inEdges.has(v)) inEdges.set(v, []);
                outEdges.get(u).push(v);
                inEdges.get(v).push(u);
            });

            const ancestors = new Set();
            const descendants = new Set();
            const upstreamEdgeKeys = new Set();
            const downstreamEdgeKeys = new Set();

            // Upstream BFS
            const upQ = [...selectedSet];
            const upVisited = new Set(selectedSet);
            while (upQ.length) {
                const cur = upQ.shift();
                (inEdges.get(cur) || []).forEach(prev => {
                    upstreamEdgeKeys.add(`${prev}->${cur}`);
                    if (!selectedSet.has(prev)) ancestors.add(prev);
                    if (!upVisited.has(prev)) {
                        upVisited.add(prev);
                        upQ.push(prev);
                    }
                });
            }

            // Downstream BFS
            const downQ = [...selectedSet];
            const downVisited = new Set(selectedSet);
            while (downQ.length) {
                const cur = downQ.shift();
                (outEdges.get(cur) || []).forEach(next => {
                    downstreamEdgeKeys.add(`${cur}->${next}`);
                    if (!selectedSet.has(next)) descendants.add(next);
                    if (!downVisited.has(next)) {
                        downVisited.add(next);
                        downQ.push(next);
                    }
                });
            }

            const hasLineage = ancestors.size > 0 || descendants.size > 0;
            return {
                active: hasLineage,
                selectedSet,
                ancestors,
                descendants,
                upstreamEdgeKeys,
                downstreamEdgeKeys
            };
        },

        computeNextStageSlotPosition(sourceRectRaw, siblingRectsRaw, otherRectsRaw, boxSizeRaw, options = {}) {
            const sourceRect = normalizeRect(sourceRectRaw);
            const boxW = Math.max(120, Math.round(Number(boxSizeRaw?.width ?? boxSizeRaw?.w) || 260));
            const boxH = Math.max(100, Math.round(Number(boxSizeRaw?.height ?? boxSizeRaw?.h) || 240));
            const maxCols = Math.max(2, Math.min(4, Math.round(Number(options.maxCols) || 4)));
            const stageGapX = Math.max(48, Number(options.stageGapX) || 108);
            const colGap = Math.max(20, Number(options.colGap) || 32);
            const rowGap = Math.max(20, Number(options.rowGap) || 36);
            const margin = Math.max(8, Number(options.margin) || 12);

            const siblings = (siblingRectsRaw || []).filter(Boolean).map(normalizeRect);
            const others = (otherRectsRaw || []).filter(Boolean).map(normalizeRect);
            const obstacles = [...siblings, ...others];

            const cellW = Math.max(boxW, ...siblings.map(r => r.width), 220);
            const cellH = Math.max(boxH, ...siblings.map(r => r.height), 180);

            const baseX = Math.round(sourceRect.x + sourceRect.width + stageGapX);
            const baseY = Math.round(sourceRect.y);

            const collides = (cand) => obstacles.some(obs => (
                cand.x < obs.x + obs.width + margin &&
                cand.x + cand.width + margin > obs.x &&
                cand.y < obs.y + obs.height + margin &&
                cand.y + cand.height + margin > obs.y
            ));

            const maxSlots = Math.max(32, obstacles.length + maxCols * 4);
            for (let slot = 0; slot < maxSlots; slot++) {
                const col = slot % maxCols;
                const row = Math.floor(slot / maxCols);
                const x = Math.round(baseX + col * (cellW + colGap));
                const y = Math.round(baseY + row * (cellH + rowGap));
                const cand = { x, y, width: boxW, height: boxH };
                if (!collides(cand)) {
                    return { x, y, col, row, slot };
                }
            }

            const fallbackSlot = siblings.length;
            const col = fallbackSlot % maxCols;
            const row = Math.floor(fallbackSlot / maxCols);
            return {
                x: Math.round(baseX + col * (cellW + colGap)),
                y: Math.round(baseY + row * (cellH + rowGap)),
                col,
                row,
                slot: fallbackSlot
            };
        },

        alignNodes(items, mode) {
            const rects = (items || []).map(item => ({
                id: item.id,
                ...normalizeRect(item)
            })).filter(r => r.id);
            if (rects.length < 2) return [];

            const minX = Math.min(...rects.map(r => r.x));
            const maxX = Math.max(...rects.map(r => r.x + r.width));
            const midX = (minX + maxX) / 2;
            const minY = Math.min(...rects.map(r => r.y));
            const maxY = Math.max(...rects.map(r => r.y + r.height));
            const midY = (minY + maxY) / 2;

            if (mode === 'align-left') {
                return rects.map(r => ({ id: r.id, x: Math.round(minX), y: Math.round(r.y) }));
            }
            if (mode === 'align-center-x') {
                return rects.map(r => ({ id: r.id, x: Math.round(midX - r.width / 2), y: Math.round(r.y) }));
            }
            if (mode === 'align-right') {
                return rects.map(r => ({ id: r.id, x: Math.round(maxX - r.width), y: Math.round(r.y) }));
            }
            if (mode === 'align-top') {
                return rects.map(r => ({ id: r.id, x: Math.round(r.x), y: Math.round(minY) }));
            }
            if (mode === 'align-center-y') {
                return rects.map(r => ({ id: r.id, x: Math.round(r.x), y: Math.round(midY - r.height / 2) }));
            }
            if (mode === 'align-bottom') {
                return rects.map(r => ({ id: r.id, x: Math.round(r.x), y: Math.round(maxY - r.height) }));
            }
            if (mode === 'distribute-h') {
                if (rects.length < 3) return rects.map(r => ({ id: r.id, x: Math.round(r.x), y: Math.round(r.y) }));
                const sorted = rects.slice().sort((a, b) => a.x - b.x || a.y - b.y);
                const first = sorted[0];
                const last = sorted[sorted.length - 1];
                const totalItemW = sorted.reduce((s, r) => s + r.width, 0);
                const span = (last.x + last.width) - first.x;
                const gap = Math.max(16, (span - totalItemW) / (sorted.length - 1));
                let curX = first.x;
                return sorted.map(r => {
                    const out = { id: r.id, x: Math.round(curX), y: Math.round(r.y) };
                    curX += r.width + gap;
                    return out;
                });
            }
            if (mode === 'distribute-v') {
                if (rects.length < 3) return rects.map(r => ({ id: r.id, x: Math.round(r.x), y: Math.round(r.y) }));
                const sorted = rects.slice().sort((a, b) => a.y - b.y || a.x - b.x);
                const first = sorted[0];
                const last = sorted[sorted.length - 1];
                const totalItemH = sorted.reduce((s, r) => s + r.height, 0);
                const span = (last.y + last.height) - first.y;
                const gap = Math.max(16, (span - totalItemH) / (sorted.length - 1));
                let curY = first.y;
                return sorted.map(r => {
                    const out = { id: r.id, x: Math.round(r.x), y: Math.round(curY) };
                    curY += r.height + gap;
                    return out;
                });
            }
            if (mode === 'pack-grid') {
                return this.arrangeNodes(
                    rects.map(r => ({ id: r.id })),
                    [],
                    n => rects.find(r => r.id === n.id),
                    { preferredPerRow: 8, maxPerRow: 10, strictPerRow: true, gridGapX: 44, gridGapY: 56 }
                );
            }
            return [];
        },

        computeDragSnap(dragRectRaw, candidateRectsRaw, thresholdWorldPx = 8) {
            const dragRect = normalizeRect(dragRectRaw);
            const candidates = (candidateRectsRaw || []).map(normalizeRect);
            const thr = Math.max(1, Number(thresholdWorldPx) || 8);
            if (!candidates.length) {
                return { dx: 0, dy: 0, guides: [] };
            }

            const dragLeft = dragRect.x;
            const dragRight = dragRect.x + dragRect.width;
            const dragCx = dragRect.x + dragRect.width / 2;
            const dragTop = dragRect.y;
            const dragBottom = dragRect.y + dragRect.height;
            const dragCy = dragRect.y + dragRect.height / 2;

            let bestX = null;
            let bestY = null;

            candidates.forEach(c => {
                const cLeft = c.x;
                const cRight = c.x + c.width;
                const cCx = c.x + c.width / 2;
                const cTop = c.y;
                const cBottom = c.y + c.height;
                const cCy = c.y + c.height / 2;

                const xPairs = [
                    [dragLeft, cLeft],
                    [dragLeft, cRight],
                    [dragRight, cRight],
                    [dragRight, cLeft],
                    [dragCx, cCx]
                ];
                xPairs.forEach(([dv, cv]) => {
                    const diff = cv - dv;
                    const dist = Math.abs(diff);
                    if (dist <= thr && (!bestX || dist < bestX.dist)) {
                        bestX = {
                            dist,
                            dx: diff,
                            axisPos: cv,
                            spanStart: Math.min(dragTop, cTop) - 18,
                            spanEnd: Math.max(dragBottom, cBottom) + 18
                        };
                    }
                });

                const yPairs = [
                    [dragTop, cTop],
                    [dragTop, cBottom],
                    [dragBottom, cBottom],
                    [dragBottom, cTop],
                    [dragCy, cCy]
                ];
                yPairs.forEach(([dv, cv]) => {
                    const diff = cv - dv;
                    const dist = Math.abs(diff);
                    if (dist <= thr && (!bestY || dist < bestY.dist)) {
                        bestY = {
                            dist,
                            dy: diff,
                            axisPos: cv,
                            spanStart: Math.min(dragLeft, cLeft) - 18,
                            spanEnd: Math.max(dragRight, cRight) + 18
                        };
                    }
                });
            });

            // Equal-gap snap along horizontal row if no stronger X axis match found
            if (!bestX) {
                const rowMates = candidates
                    .filter(c => Math.min(dragBottom, c.y + c.height) - Math.max(dragTop, c.y) > 16)
                    .sort((a, b) => a.x - b.x);
                if (rowMates.length >= 2) {
                    const leftNeighbors = rowMates.filter(c => c.x + c.width <= dragLeft + thr);
                    if (leftNeighbors.length >= 2) {
                        const a = leftNeighbors[leftNeighbors.length - 2];
                        const b = leftNeighbors[leftNeighbors.length - 1];
                        const gap = b.x - (a.x + a.width);
                        if (gap > 8 && gap < 600) {
                            const targetX = b.x + b.width + gap;
                            const diff = targetX - dragLeft;
                            if (Math.abs(diff) <= thr) {
                                bestX = {
                                    dist: Math.abs(diff),
                                    dx: diff,
                                    axisPos: targetX,
                                    spanStart: Math.min(dragTop, b.y) - 14,
                                    spanEnd: Math.max(dragBottom, b.y + b.height) + 14
                                };
                            }
                        }
                    }
                }
            }

            const guides = [];
            if (bestX) {
                guides.push({
                    orientation: 'v',
                    pos: Math.round(bestX.axisPos),
                    start: Math.round(bestX.spanStart),
                    end: Math.round(bestX.spanEnd)
                });
            }
            if (bestY) {
                guides.push({
                    orientation: 'h',
                    pos: Math.round(bestY.axisPos),
                    start: Math.round(bestY.spanStart),
                    end: Math.round(bestY.spanEnd)
                });
            }

            return {
                dx: bestX ? bestX.dx : 0,
                dy: bestY ? bestY.dy : 0,
                guides
            };
        }
    };

    return {
        ViewportVirtualizer,
        DiffUndoManager,
        IncrementalSyncTracker,
        GraphLayoutAndAlignEngine,
        rectsIntersect
    };
});
