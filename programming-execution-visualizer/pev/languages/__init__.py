"""言語アダプターの登録簿。新しい言語はここに追加する。"""

from .java.adapter import JavaAdapter
from .python.adapter import PythonAdapter

_ADAPTERS = {a.id: a for a in (PythonAdapter(), JavaAdapter())}


def get(language_id):
    return _ADAPTERS.get(language_id)


def all_info():
    return [a.info() for a in _ADAPTERS.values()]
