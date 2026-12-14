using System;
using System.Collections.Generic;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace WodiTradeView {
    sealed class Terminal : Form {
        const string Home = "https://terminal.wodi.local/index.html?v=1.2.19";
        readonly WebView2 view = new WebView2();
        readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 16000000 };
        readonly ConcurrentQueue<Tuple<int,string>> queue = new ConcurrentQueue<Tuple<int,string>>();
        readonly Timer flush = new Timer { Interval = 65 };
        readonly string baseDir = AppDomain.CurrentDomain.BaseDirectory;
        readonly HashSet<string> readMethods = new HashSet<string> {
            "initialize","quote.quote","quote.depth","quote.candlesticks","quote.calc_indexes",
            "quote.option_chain_expiry_date_list","quote.option_chain_info_by_date","quote.option_quote",
            "quote.subscribe","quote.unsubscribe"
        };
        Process feed, login, ibkr;
        int generation;
        public Terminal() {
            Text = "WodiTradeView 1.2  ·  美股期权终端";
            Size = new Size(1540, 990);
            MinimumSize = new Size(890, 640);
            WindowState = FormWindowState.Maximized;
            BackColor = Color.FromArgb(16, 20, 24);
            view.Dock = DockStyle.Fill; Controls.Add(view);
            Shown += async delegate {
                try {
                    var userdata = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"WodiTradeView","WebView");
                    var env = await CoreWebView2Environment.CreateAsync(null, userdata);
                    await view.EnsureCoreWebView2Async(env);
                    var core = view.CoreWebView2;
                    core.Settings.AreDefaultContextMenusEnabled = false;
                    core.SetVirtualHostNameToFolderMapping("terminal.wodi.local", Path.Combine(baseDir,"ui"), CoreWebView2HostResourceAccessKind.Deny);
                    core.NavigationStarting += (s,e) => { e.Cancel = e.Uri != Home; };
                    core.NewWindowRequested += (s,e) => { e.Handled = true; };
                    core.WebMessageReceived += Receive;
                    core.Navigate(Home);
                    flush.Tick += Flush; flush.Start();
                } catch(Exception ex) { MessageBox.Show("启动失败。请确认已安装 Microsoft Edge WebView2 Runtime。\n"+ex.Message,Text); Close(); }
            };
            FormClosed += delegate { flush.Stop(); StopFeed(); };
        }
        string Cli { get { return Path.Combine(baseDir,"bin","longbridge.exe"); } }
        void Send(object obj) { view.CoreWebView2.PostWebMessageAsJson(json.Serialize(obj)); }
        void StopFeed() {
            if(ibkr!=null){
                try { if(!ibkr.HasExited)ibkr.Kill(); } catch(InvalidOperationException) {}
                ibkr.Dispose(); ibkr=null;
            }
            StopLongbridge();
        }
        void StopLongbridge() {
            if(feed == null) return;
            try { feed.StandardInput.Close(); if(!feed.HasExited) feed.Kill(); } catch(InvalidOperationException) {}
            feed.Dispose(); feed = null;
        }
        void StartIbkr(Dictionary<string,object> args, int session) {
            string symbol=Convert.ToString(args["symbol"]);
            int port=Convert.ToInt32(args["port"]), client=Convert.ToInt32(args["client"]);
            if(!System.Text.RegularExpressions.Regex.IsMatch(symbol,@"\A[A-Z][A-Z0-9.-]{0,14}\z") ||
               port<1 || port>65535 || client<1) throw new ArgumentException("IBKR 标的、端口或客户 ID 无效");
            if(ibkr!=null){
                if(!ibkr.HasExited)throw new InvalidOperationException("请先结束当前 IBKR 会话");
                ibkr.Dispose(); ibkr=null;
            }
            string python=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                @"WodiTradeView\IBKR-v3\Scripts\python.exe");
            if(!File.Exists(python) || !File.Exists(Path.Combine(baseDir,"src","ibkr.py")) || !File.Exists(Path.Combine(baseDir,"src","ib_options.py")))
                throw new InvalidOperationException("缺少 IBKR 行情组件，请在终端目录运行 setup-ibkr.cmd");
            var channel=Convert.ToBoolean(args["chart"])?"both":"options";
            var info=new ProcessStartInfo(python,"-I -B -u src\\ibkr.py "+symbol+" "+port+" "+client+" "+channel){
                WorkingDirectory=baseDir, UseShellExecute=false, CreateNoWindow=true,
                RedirectStandardInput=true, RedirectStandardOutput=true, RedirectStandardError=true, StandardOutputEncoding=Encoding.UTF8
            };
            var p=new Process {StartInfo=info};
            p.OutputDataReceived+=(s,e)=>queue.Enqueue(Tuple.Create(session,e.Data??"{\"host\":\"ibkr\",\"kind\":\"ended\"}"));
            p.ErrorDataReceived+=delegate { };
            try { p.Start(); ibkr=p; p.BeginOutputReadLine(); p.BeginErrorReadLine(); }
            catch { p.Dispose(); ibkr=null; throw; }
        }
        void StartFeed(int session) {
            var info = new ProcessStartInfo(Cli,"serve") { UseShellExecute=false,CreateNoWindow=true,
                RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true,
                StandardOutputEncoding=Encoding.UTF8,StandardErrorEncoding=Encoding.UTF8 };
            info.EnvironmentVariables["LONGBRIDGE_ENABLE_OVERNIGHT"]="true";
            var p = new Process { StartInfo=info, EnableRaisingEvents=true };
            p.OutputDataReceived += (s,e) => { if(e.Data != null) queue.Enqueue(Tuple.Create(session,e.Data)); };
            p.ErrorDataReceived += delegate { }; // CLI diagnostics can contain account details.
            p.Exited += (s,e) => queue.Enqueue(Tuple.Create(session,"{\"host\":\"closed\"}"));
            p.Start(); feed=p; p.BeginOutputReadLine(); p.BeginErrorReadLine();
        }
        void Flush(object sender,EventArgs args) {
            var batch = new List<string>(); Tuple<int,string> item;
            for(int i=0; i<1600 && queue.TryDequeue(out item); i++)
                if(item.Item1==generation && item.Item2.StartsWith("{")) batch.Add(item.Item2);
            if(batch.Count>0) view.CoreWebView2.PostWebMessageAsJson("{\"session\":"+generation+",\"batch\":["+String.Join(",",batch)+"]}");
        }
        void Receive(object sender,CoreWebView2WebMessageReceivedEventArgs ev) {
            if(ev.Source!=Home) return;
            int id=0;
            try {
                var m=json.Deserialize<Dictionary<string,object>>(ev.WebMessageAsJson);
                var action=Convert.ToString(m["action"]);
                if(action=="reset") {
                    generation=Convert.ToInt32(m["session"]); StopFeed(); return;
                }
                if(action=="login") {
                    if(login != null && !login.HasExited) return;
                    login=new Process { StartInfo=new ProcessStartInfo(Cli,"auth login"){UseShellExecute=true} };
                    login.EnableRaisingEvents=true;
                    login.Exited += (s,e) => { var ok=((Process)s).ExitCode==0; if(!IsDisposed && IsHandleCreated) BeginInvoke((Action)(() => Send(new {host="loginDone",ok=ok}))); };
                    try { login.Start(); } catch { login.Dispose(); login=null; Send(new {host="loginDone",ok=false}); }
                    return;
                }
                if(action!="request" || Convert.ToInt32(m["session"])!=generation) return;
                id=Convert.ToInt32(m["id"]);
                var method=Convert.ToString(m["method"]);
                object parameters=m["params"];
                if(method=="ibkr.start"){
                    StartIbkr((Dictionary<string,object>)parameters,generation);
                    Send(new {session=generation,batch=new[]{new {id=id,result=true}}});
                    return;
                }
                if(method=="ibkr.window" || method=="ibkr.oi"){
                    if(ibkr==null || ibkr.HasExited)throw new InvalidOperationException("IBKR 未连接");
                    var args=(Dictionary<string,object>)parameters;
                    var expiry=Convert.ToString(args["expiry"]);
                    var spot=Convert.ToDouble(args["spot"]);
                    var scope=Convert.ToInt32(args["scope"]);
                    var watch=Convert.ToInt32(args["watch"]);
                    if(!System.Text.RegularExpressions.Regex.IsMatch(expiry,@"\A(?:[0-9]{4}-[0-9]{2}-[0-9]{2})?\z")
                       || !(spot>=0 && spot<10000000) || (spot==0 && method!="ibkr.window")
                       || scope<1 || scope>81 || watch<1 || watch>15)
                        throw new ArgumentException("无效的期权查询范围");
                    ibkr.StandardInput.WriteLine(json.Serialize(new {id,method,expiry,spot,scope,watch}));
                    ibkr.StandardInput.Flush();
                    return;
                }
                if(method=="chart.minutes") {
                    var args=(Dictionary<string,object>)parameters;
                    var symbol=Convert.ToString(args["symbol"]);
                    if(!System.Text.RegularExpressions.Regex.IsMatch(symbol,@"^[A-Z][A-Z0-9.-]{0,14}\.US$"))
                        throw new ArgumentException("无效的美股代码");
                    var count=Math.Min(1000,Math.Max(1,Convert.ToInt32(args["count"])));
                    method="api.post";
                    parameters=new {path="/quote/candlesticks",body=new {symbol=symbol,period=1,count=count,adjust_type=0,trade_session=100}};
                } else if(!readMethods.Contains(method)) throw new InvalidOperationException("仅支持行情接口");
                if(feed==null || feed.HasExited) {StopLongbridge(); StartFeed(generation);}
                var req=new {jsonrpc="2.0",id=id,method=method,@params=parameters};
                feed.StandardInput.WriteLine(json.Serialize(req)); feed.StandardInput.Flush();
            } catch(Exception ex) { Send(new {session=generation,batch=new[]{new {id=id,error=new {message=ex.Message}}}}); }
        }
        [STAThread] static void Main() { System.Net.ServicePointManager.SecurityProtocol=System.Net.SecurityProtocolType.Tls12; Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false); Application.Run(new Terminal()); }
    }
}
