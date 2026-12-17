#!/usr/bin/env python3
"""Active Recall Studio 起動スクリプト: python run.py [--port 8765] [--data-dir data]"""

import sys

from ars.server import main

if __name__ == "__main__":
    sys.exit(main())
