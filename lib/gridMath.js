// Pure grid geometry, slot ordering, collision resolution, and spatial navigation math.
import {FILL_DIRECTION, GRID_MARGIN, START_CORNER} from './constants.js';

export function computeGridMetrics(areaWidth, areaHeight, cellWidth, cellHeight, spacing, margin = GRID_MARGIN) {
    const usableW = Math.max(cellWidth, areaWidth - margin * 2);
    const usableH = Math.max(cellHeight, areaHeight - margin * 2);

    const stepX = cellWidth + spacing;
    const stepY = cellHeight + spacing;

    const cols = Math.max(1, Math.floor((usableW + spacing) / stepX));
    const rows = Math.max(1, Math.floor((usableH + spacing) / stepY));

    const totalGridW = cols * cellWidth + (cols - 1) * spacing;
    const totalGridH = rows * cellHeight + (rows - 1) * spacing;

    const offsetX = Math.max(margin, Math.floor((areaWidth - totalGridW) / 2));
    const offsetY = Math.max(margin, Math.floor((areaHeight - totalGridH) / 2));

    return {
        cols,
        rows,
        cellWidth,
        cellHeight,
        spacing,
        stepX,
        stepY,
        offsetX,
        offsetY,
        margin,
    };
}

export function cellToCoords(col, row, metrics) {
    const clampedCol = Math.max(0, Math.min(metrics.cols - 1, col));
    const clampedRow = Math.max(0, Math.min(metrics.rows - 1, row));
    return {
        x: metrics.offsetX + clampedCol * metrics.stepX,
        y: metrics.offsetY + clampedRow * metrics.stepY,
    };
}

export function coordsToCell(x, y, metrics) {
    const col = Math.floor((x - metrics.offsetX + metrics.spacing / 2) / metrics.stepX);
    const row = Math.floor((y - metrics.offsetY + metrics.spacing / 2) / metrics.stepY);
    return {
        col: Math.max(0, Math.min(metrics.cols - 1, col)),
        row: Math.max(0, Math.min(metrics.rows - 1, row)),
    };
}

export function cellKey(col, row) {
    return `${col},${row}`;
}

export function getOrderedSlots(cols, rows, startCorner = START_CORNER.TOP_LEFT, fillDirection = FILL_DIRECTION.VERTICAL) {
    const colOrder = [];
    const rowOrder = [];

    const rightToLeft = startCorner === START_CORNER.TOP_RIGHT || startCorner === START_CORNER.BOTTOM_RIGHT;
    const bottomToTop = startCorner === START_CORNER.BOTTOM_LEFT || startCorner === START_CORNER.BOTTOM_RIGHT;

    for (let c = 0; c < cols; c++)
        colOrder.push(rightToLeft ? cols - 1 - c : c);
    for (let r = 0; r < rows; r++)
        rowOrder.push(bottomToTop ? rows - 1 - r : r);

    const slots = [];
    if (fillDirection === FILL_DIRECTION.HORIZONTAL) {
        for (const row of rowOrder) {
            for (const col of colOrder)
                slots.push({col, row});
        }
    } else {
        for (const col of colOrder) {
            for (const row of rowOrder)
                slots.push({col, row});
        }
    }
    return slots;
}

export function findNextFreeCell(cols, rows, startCorner, fillDirection, occupiedSet) {
    const slots = getOrderedSlots(cols, rows, startCorner, fillDirection);
    for (const slot of slots) {
        if (!occupiedSet.has(cellKey(slot.col, slot.row)))
            return slot;
    }
    return null;
}

export function findNearestFreeCell(targetCol, targetRow, cols, rows, occupiedSet) {
    const clampedCol = Math.max(0, Math.min(cols - 1, targetCol));
    const clampedRow = Math.max(0, Math.min(rows - 1, targetRow));

    if (!occupiedSet.has(cellKey(clampedCol, clampedRow)))
        return {col: clampedCol, row: clampedRow};

    let best = null;
    let bestDistSq = Infinity;
    for (let c = 0; c < cols; c++) {
        for (let r = 0; r < rows; r++) {
            if (occupiedSet.has(cellKey(c, r)))
                continue;
            const dc = c - clampedCol;
            const dr = r - clampedRow;
            const distSq = dc * dc + dr * dr;
            if (distSq < bestDistSq) {
                bestDistSq = distSq;
                best = {col: c, row: r};
            }
        }
    }
    return best;
}

export function rectsIntersect(a, b) {
    return a.x < b.x + b.width &&
        a.x + a.width > b.x &&
        a.y < b.y + b.height &&
        a.y + a.height > b.y;
}

export function findSpatialNeighbor(currentPos, direction, candidates) {
    // candidates: array of { id, x, y }
    let best = null;
    let bestScore = Infinity;

    for (const cand of candidates) {
        if (cand.id === currentPos.id)
            continue;
        const dx = cand.x - currentPos.x;
        const dy = cand.y - currentPos.y;

        let primary = 0;
        let secondary = 0;
        switch (direction) {
        case 'left':
            if (dx >= -4)
                continue;
            primary = -dx;
            secondary = Math.abs(dy);
            break;
        case 'right':
            if (dx <= 4)
                continue;
            primary = dx;
            secondary = Math.abs(dy);
            break;
        case 'up':
            if (dy >= -4)
                continue;
            primary = -dy;
            secondary = Math.abs(dx);
            break;
        case 'down':
            if (dy <= 4)
                continue;
            primary = dy;
            secondary = Math.abs(dx);
            break;
        default:
            continue;
        }

        // Strongly prefer items aligned along the movement axis
        const score = primary + secondary * 2.5;
        if (score < bestScore) {
            bestScore = score;
            best = cand;
        }
    }
    return best;
}
