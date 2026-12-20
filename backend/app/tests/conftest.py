import os
import tempfile

# Ensure pytest never touches production /data
_TEST_DIR = tempfile.mkdtemp(prefix="noten_pytest_")
os.environ["DATA_DIR"] = _TEST_DIR
