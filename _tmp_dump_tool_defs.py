import importlib.util, pathlib, sys, json
p = pathlib.Path(r"d:\cursor IDE\cursor逆向agent文档\generate_cursor_prompt.py")
spec = importlib.util.spec_from_file_location("gen", p)
mod = importlib.util.module_from_spec(spec)
sys.modules[spec.name]=mod
spec.loader.exec_module(mod)
print(json.dumps(mod.TOOL_DEFINITIONS, ensure_ascii=False, indent=2))
