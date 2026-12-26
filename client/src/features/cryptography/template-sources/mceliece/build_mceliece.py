"""Build the editable PQClean Classic McEliece sources with a local C compiler."""

import argparse
from pathlib import Path
import re
import subprocess
import sys
import tempfile


def unpack(bundle, directory):
    parts = re.split(r'^/\* quantum-studio-file: ([a-z0-9_]+\.[ch]) \*/\n',
                     bundle.read_text(encoding='utf-8'), flags=re.MULTILINE)
    if parts[0].strip() or len(parts) == 1:
        raise ValueError(f'Missing source markers in {bundle.name}')
    sources = []
    for name, content in zip(parts[1::2], parts[2::2]):
        target = directory / name
        with target.open('x', encoding='utf-8') as stream:
            stream.write(content)
        if target.suffix == '.c':
            sources.append(str(target))
    return sources


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cc', default='cc', help='C compiler executable')
    args = parser.parse_args()
    project = Path(__file__).resolve().parent
    link_flag = '-dynamiclib' if sys.platform == 'darwin' else '-shared'
    with tempfile.TemporaryDirectory(prefix='mceliece-source-') as temp:
        source_dir = Path(temp)
        sources = unpack(project / 'mceliece-source.c', source_dir)
        unpack(project / 'mceliece-source.h', source_dir)
        subprocess.run([args.cc, '-std=c99', '-O2', '-fPIC', link_flag,
                        '-I', str(source_dir), '-I', str(project), *sources, str(project / 'fips202.c'),
                        '-o', str(project / 'libmceliece348864.so')], check=True)


if __name__ == '__main__':
    main()
