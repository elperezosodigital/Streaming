"""Medianas de medidas.tsv: versión, arranque, ms, memoria máxima (kB), pedidos, bytes, bytes de /api/library."""
import statistics, sys
rows = [l.rstrip('\n').split('\t') for l in open(sys.argv[1])]
print('versión  arranque  ms (todas)  memoria MB  pedidos  kB totales  kB biblioteca')
for v in ('antes', 'ahora'):
    for c in ('frio', 'tibio'):
        r = [x for x in rows if x[:2] == [v, c] and x[2]]
        if not r: continue
        med = lambda i: statistics.median(float(x[i] or 0) for x in r)
        print(f"{v:8} {c:9} {med(2):.0f} ({', '.join(x[2] for x in r)})  {med(3)/1024:.0f}  {med(4):.0f}  {med(5)/1024:.1f}  {med(6)/1024:.1f}")
