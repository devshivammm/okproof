"""Launcher for okproof.

okproof is a Node.js command line tool and GitHub Action that checks a pull request against the acceptance
criteria in its issue. This package only makes `pip install okproof` give you the `okproof` command: it runs the
npm package of the same version with npx. Node.js 20 or newer must be installed.

Source, docs and issues: https://github.com/okproof/okproof
"""
import os
import shutil
import subprocess
import sys

__version__ = "0.6.2"

NODE_HELP = (
    "okproof needs Node.js 20 or newer (it provides npx). Install it from https://nodejs.org and run this again.\n"
    "Docs: https://okproof.github.io/okproof/"
)


def find_npx():
    """The npx executable, or None. On Windows it is npx.cmd."""
    return shutil.which("npx.cmd" if os.name == "nt" else "npx")


def build_command(npx, args):
    """The command line that runs the npm package at this launcher's version."""
    return [npx, "--yes", "okproof@" + __version__, *args]


def main(argv=None):
    args = list(sys.argv[1:] if argv is None else argv)
    npx = find_npx()
    if npx is None:
        print(NODE_HELP, file=sys.stderr)
        return 127
    return subprocess.call(build_command(npx, args))


if __name__ == "__main__":
    sys.exit(main())
