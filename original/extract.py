from html.parser import HTMLParser
import sys
class H(HTMLParser):
 d=0
 def handle_starttag(self,t,a):
  if t in ('script','style','svg'):self.d+=1
 def handle_endtag(self,t):
  if t in ('script','style','svg'):self.d-=1
 def handle_data(self,s):
  if not self.d and s.strip(): print(s.strip())
for f in sys.argv[1:]:
 with open('original/'+f+'.txt','w',encoding='utf8') as sys.stdout:H().feed(open('original/'+f+'.html',encoding='utf8').read())
