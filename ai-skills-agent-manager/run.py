"""起動用エントリポイント: python run.py [--port 8765] [--with-samples] [--open]"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

if sys.version_info < (3, 10):
    sys.exit("Python 3.10 以上が必要です。現在: " + sys.version.split()[0])

from aisam.server import main  # noqa: E402

if __name__ == "__main__":
    main()
