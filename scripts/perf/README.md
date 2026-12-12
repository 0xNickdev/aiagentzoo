# Profiling north

1. `scp -P 6969 scripts/perf/prof.mjs ubuntu@51.68.215.55:/tmp/prof.mjs`
2. On the VPS: `docker cp /tmp/prof.mjs zoo-north:/tmp/prof.mjs && docker exec zoo-north node -e "process.kill(1,'SIGUSR1')"` (no `kill` in the image; the inspector opens on 127.0.0.1:9229 inside the container)
3. `docker exec zoo-north node /tmp/prof.mjs 300 /tmp/north.cpuprofile && docker cp zoo-north:/tmp/north.cpuprofile /tmp/` then scp it back.
4. `node scripts/perf/runs.mjs north.cpuprofile 500`: true stalls (consecutive non-idle samples) over 500 ms, top app frames inclusive and self.
   `bursts.mjs` groups samples with gaps under 50 ms (coarser).

Startup window: restart with `bash ~/zoo-run.sh north`, wait for "Debugger listening" after SIGUSR1, profile 110 s.
Stall log lines: `docker logs -t zoo-north | grep "\[stall\]"` (src/stalls.ts).
