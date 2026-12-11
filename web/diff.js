// A unified diff of two texts, line by line, in the format `git apply` reads.
// The files edited here are a few hundred lines, so a plain LCS table is enough.

export function unifiedDiff(oldText, newText, path, context = 3) {
    if (oldText === newText)
        return '';
    const a = splitLines(oldText), b = splitLines(newText);
    const ops = diffLines(a.lines, b.lines);              // [{op:' '|'-'|'+', line}]

    // Group the edits into hunks with `context` unchanged lines around them.
    const hunks = [];
    let i = 0;
    while (i < ops.length) {
        if (ops[i].op === ' ') { i++; continue; }
        let start = Math.max(0, i - context), end = i;
        // extend while the next edit is within 2*context unchanged lines
        for (;;) {
            while (end < ops.length && ops[end].op !== ' ') end++;
            let gap = end;
            while (gap < ops.length && ops[gap].op === ' ') gap++;
            if (gap < ops.length && gap - end <= 2 * context) { end = gap; continue; }
            end = Math.min(ops.length, end + context);
            break;
        }
        hunks.push([start, end]);
        i = end;
    }

    // Line numbers of each op in a and b.
    const pos = [];
    let la = 1, lb = 1;
    for (const o of ops) {
        pos.push([la, lb]);
        if (o.op !== '+') la++;
        if (o.op !== '-') lb++;
    }

    let out = `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n`;
    for (const [s, e] of hunks) {
        const part = ops.slice(s, e);
        const na = part.filter(o => o.op !== '+').length;
        const nb = part.filter(o => o.op !== '-').length;
        const sa = na ? pos[s][0] : pos[s][0] - 1;
        const sb = nb ? pos[s][1] : pos[s][1] - 1;
        out += `@@ -${sa},${na} +${sb},${nb} @@\n`;
        for (let k = s; k < e; k++) {
            out += ops[k].op + ops[k].line + '\n';
            // the last line of a file without a final newline
            const isLastA = ops[k].op !== '+' && pos[k][0] === a.lines.length && !a.finalNewline;
            const isLastB = ops[k].op !== '-' && pos[k][1] === b.lines.length && !b.finalNewline;
            if ((ops[k].op === '-' && isLastA) || (ops[k].op === '+' && isLastB)
                || (ops[k].op === ' ' && (isLastA || isLastB)))
                out += '\\ No newline at end of file\n';
        }
    }
    return out;
}

function splitLines(text) {
    const finalNewline = text.endsWith('\n');
    const lines = text.split('\n');
    if (finalNewline) lines.pop();
    return { lines, finalNewline };
}

function diffLines(a, b) {
    // Strip the common head and tail first: edits are usually small.
    let head = 0;
    while (head < a.length && head < b.length && a[head] === b[head]) head++;
    let tail = 0;
    while (tail < a.length - head && tail < b.length - head
           && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
    const A = a.slice(head, a.length - tail), B = b.slice(head, b.length - tail);

    const n = A.length, m = B.length;
    const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--)
        for (let j = m - 1; j >= 0; j--)
            L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);

    const ops = a.slice(0, head).map(line => ({ op: ' ', line }));
    let i = 0, j = 0;
    while (i < n || j < m) {
        if (i < n && j < m && A[i] === B[j]) { ops.push({ op: ' ', line: A[i] }); i++; j++; }
        else if (i < n && (j === m || L[i + 1][j] >= L[i][j + 1])) { ops.push({ op: '-', line: A[i] }); i++; }
        else { ops.push({ op: '+', line: B[j] }); j++; }
    }
    for (const line of a.slice(a.length - tail)) ops.push({ op: ' ', line });
    return ops;
}
