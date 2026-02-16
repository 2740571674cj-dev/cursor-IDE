import re
p=r"d:\\cursor IDE\\cursor逆向agent文档\\generate_cursor_prompt.py"
text=open(p,'r',encoding='utf-8').read()
start=text.index('TOOL_DEFINITIONS')
block=text[start:start+200000]
names=re.findall(r'"name"\s*:\s*"([^"]+)"', block)
seen=set(); out=[]
for n in names:
    if n not in seen:
        seen.add(n); out.append(n)
print('count',len(out))
for n in out:
    print(n)
