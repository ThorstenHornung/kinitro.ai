#!/usr/bin/env python3
# Purpose: run a plugin's tests the way `claude plugin test <dir>` does (one child per *.test.ts / *.test.tsx file) and write a JUnit XML
#          report, because `claude plugin test` itself writes no report (its totals exist only as console text; R11 wants counts from an artifact).
#          Each child prints one line `claude-plugin-test-report {json}` with { file, results: [{ title, ms, failure, advice }] }; this script
#          collects those lines, so the counts in the XML are the host's own per-test results. A file with no report line is one <error>.
# Date: 2026-12-14 (item #5930)
# Owner: Architect seat (kinitro plugin)
# Usage: py tools/plugin-test-junit.py [plugin dir, default plugins/kinitro] [-o report.xml] [-j jobs]
# Exit: 0 all green, 1 any failure or error, 2 no test file found.
import argparse, concurrent.futures, glob, json, os, subprocess, sys, xml.etree.ElementTree as ET

PREFIX = 'claude-plugin-test-report '

def run_file(claude, plugin_dir, path):
    p = subprocess.run([claude, 'plugin', 'test', '--file', path, plugin_dir], capture_output=True, text=True)
    out = p.stdout + '\n' + p.stderr
    for line in out.splitlines():
        if line.startswith(PREFIX):
            return path, json.loads(line[len(PREFIX):]), None
    return path, None, f'no report line (exit {p.returncode}): {out.strip()[:2000]}'

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('dir', nargs='?', default='plugins/kinitro')
    ap.add_argument('-o', '--out', default='plugin-test-junit.xml')
    ap.add_argument('-j', '--jobs', type=int, default=4)
    ap.add_argument('--claude', default='claude')
    a = ap.parse_args()
    plugin_dir = os.path.abspath(a.dir)
    files = sorted(glob.glob(os.path.join(plugin_dir, '**', '*.test.ts'), recursive=True) + glob.glob(os.path.join(plugin_dir, '**', '*.test.tsx'), recursive=True))
    files = [f for f in files if '/node_modules/' not in f]
    if not files:
        print(f'no test files under {plugin_dir}', file=sys.stderr); return 2
    with concurrent.futures.ThreadPoolExecutor(a.jobs) as ex:
        runs = list(ex.map(lambda f: run_file(a.claude, plugin_dir, f), files))
    root = ET.Element('testsuites')
    tot = dict(tests=0, failures=0, errors=0, skipped=0)
    for path, rep, err in runs:
        suite = ET.SubElement(root, 'testsuite', name=os.path.relpath(path, plugin_dir))
        n = f = e = s = 0
        if rep is None:
            case = ET.SubElement(suite, 'testcase', name='(file did not report)', classname=suite.get('name'))
            ET.SubElement(case, 'error', message='no report').text = err
            n, e = 1, 1
        else:
            for r in rep.get('results', []):
                case = ET.SubElement(suite, 'testcase', name=r['title'], classname=suite.get('name'), time=f"{r.get('ms', 0) / 1000:.3f}")
                n += 1
                if r.get('failure'):
                    ET.SubElement(case, 'failure', message=str(r['failure']).splitlines()[0][:300]).text = str(r['failure'])
                    f += 1
                elif r.get('skipped'):
                    ET.SubElement(case, 'skipped'); s += 1
        suite.set('tests', str(n)); suite.set('failures', str(f)); suite.set('errors', str(e)); suite.set('skipped', str(s))
        for k, v in (('tests', n), ('failures', f), ('errors', e), ('skipped', s)): tot[k] += v
    for k, v in tot.items(): root.set(k, str(v))
    ET.indent(root)
    ET.ElementTree(root).write(a.out, encoding='utf-8', xml_declaration=True)
    print(f"{a.out}: tests={tot['tests']} failures={tot['failures']} errors={tot['errors']} skipped={tot['skipped']} files={len(files)}")
    return 1 if tot['failures'] or tot['errors'] else 0

sys.exit(main())
