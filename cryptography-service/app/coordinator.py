"""Private POSIX job entry point. Reads only the worker's bounded control payload."""
import json
import sys
from multiprocessing.connection import Connection

from .config import Settings
from .workers import child


if __name__ == "__main__":
    data = json.loads(sys.stdin.buffer.read(96 * 1024))
    connection = Connection(int(sys.argv[1]), readable=False)
    child(data["job"], Settings(**data["limits"]), connection)
