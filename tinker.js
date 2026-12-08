// Read-only Tinker: PHP prepended to the user's code so the database refuses
// writes. Only the database is guarded; cache, queues, mail, HTTP and files
// are not. It prevents accidental writes by an agent but is not a security
// boundary: the code runs in-process with the app's credentials. For a hard
// guarantee, use a database user that only has SELECT grants.

const PRELUDE = String.raw`
$__vmcpGuarded = new \WeakMap();
$__vmcpGuard = function ($c) use ($__vmcpGuarded) {
    if (! $c instanceof \Illuminate\Database\Connection || isset($__vmcpGuarded[$c])) { return; }
    $__vmcpGuarded[$c] = true;
    match ($c->getDriverName()) {
        'mysql', 'mariadb' => $c->statement('SET SESSION TRANSACTION READ ONLY'),
        'pgsql' => $c->statement('SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY'),
        'sqlite' => $c->statement('PRAGMA query_only = ON'),
        default => throw new \RuntimeException('vapor-mcp read-only: unsupported database driver '.$c->getDriverName()),
    };
    $c->beforeExecuting(function ($query) {
        $s = trim(preg_replace('~/\*.*?\*/|--[^\n]*~s', ' ', (string) $query));
        $verb = strtolower(preg_match('~^\(*\s*(\w+)~', $s, $m) ? $m[1] : '');
        $ok = in_array($verb, ['select', 'show', 'explain', 'describe', 'desc', 'with', 'values', 'table'], true)
            && ! preg_match('~;\s*\S~', $s)
            && ! preg_match('~\binto\s+(outfile|dumpfile)\b|\bfor\s+(update|share|no\s+key\s+update|key\s+share)\b|\block\s+in\s+share\s+mode\b~i', $s)
            && ($verb === 'select' || ! preg_match('~\b(insert|update|delete|replace|merge|create|alter|drop|truncate|rename|grant|revoke|call|load|handler|lock|unlock|set|do|copy|vacuum|analyze|attach|detach|pragma)\b~i', $s));
        if (! $ok) {
            throw new \RuntimeException('vapor-mcp read-only: blocked query: '.\Illuminate\Support\Str::limit($s, 200));
        }
    });
};
\Illuminate\Support\Facades\Event::listen(\Illuminate\Database\Events\ConnectionEstablished::class, fn ($e) => $__vmcpGuard($e->connection));
foreach (\Illuminate\Support\Facades\DB::getConnections() as $__vmcpC) { $__vmcpGuard($__vmcpC); }
unset($__vmcpC);
`;

export function readOnlyTinker(code) {
	return `${PRELUDE.trim()}\n${code}`;
}
