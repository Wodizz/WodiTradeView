using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace WodiTradeView {
    sealed class AiGateway : IDisposable {
        const string DefaultUrl="https://openrouter.ai/api/v1/chat/completions";
        const string Instructions="你是中文期权行情分析员。只使用随附 JSON 时点快照，无外部新闻或事后数据。先写一句盘面判断，再分段写关键价位与触发条件、大单与量能、数据限制。引用实际数值和单位，指出冲突信号。区别标的当前时段、图表选中时段、期权最后成交及快照时间，夜盘不可把旧期权价格说成同步实时。模拟数据明确标示模拟。墙、Gamma Flip、GEX 只覆盖给定到期日和样本。Call 正 Put 负是假设；主动方向是估计，大单不能证明开平仓。CTA 是模型，CFTC 是纳指期货周报。比率按字段单位解释。null 或覆盖不足要注明，不推算缺失数据。给出观察条件，不编造预测概率。使用简洁中文纯文本。";
        readonly JavaScriptSerializer json=new JavaScriptSerializer();
        readonly string path;
        readonly HttpClient client;
        CancellationTokenSource running;
        int runningId;
        public AiGateway(string directory) {
            path=Path.Combine(directory,"model-api.json");
            client=new HttpClient(new HttpClientHandler {AllowAutoRedirect=false, UseCookies=false}) {
                Timeout=TimeSpan.FromSeconds(100), MaxResponseContentBufferSize=1024*1024
            };
        }
        static string Read(Dictionary<string,object> data,string key) {
            object val;return data.TryGetValue(key,out val)?Convert.ToString(val).Trim():"";
        }
        Dictionary<string,object> Load() {
            if(!File.Exists(path))return new Dictionary<string,object>();
            return json.Deserialize<Dictionary<string,object>>(File.ReadAllText(path,Encoding.UTF8));
        }
        static Uri Endpoint(string value) {
            Uri uri;
            if(!Uri.TryCreate(value,UriKind.Absolute,out uri) || uri.Host.Length==0 ||
                !(uri.Scheme=="https" || (uri.Scheme=="http" && uri.IsLoopback)) ||
                uri.UserInfo.Length>0 || uri.Query.Length>0 || uri.Fragment.Length>0)
                throw new ArgumentException("请输入 HTTPS API 地址。本机服务可用 http://localhost 或 127.0.0.1。");
            string url=uri.AbsoluteUri.TrimEnd('/');
            if(!url.EndsWith("/chat/completions",StringComparison.Ordinal))url+="/chat/completions";
            return new Uri(url);
        }
        static object Public(Dictionary<string,object> cfg) {
            string url=Read(cfg,"endpoint"),model=Read(cfg,"model");
            return new {endpoint=url.Length==0?DefaultUrl:url,model=model,hasKey=Read(cfg,"protectedKey").Length>0,configured=model.Length>0};
        }
        object Save(Dictionary<string,object> args) {
            Uri url=Endpoint(Read(args,"endpoint"));
            string model=Read(args,"model"),key=Read(args,"key");
            if(model.Length==0 || model.Length>250)throw new ArgumentException("请填写服务商的模型 ID。");
            var old=Load();
            string secret=url.AbsoluteUri==Read(old,"endpoint")?Read(old,"protectedKey"):"";
            if(key.Length>0)secret=Convert.ToBase64String(ProtectedData.Protect(Encoding.UTF8.GetBytes(key),null,DataProtectionScope.CurrentUser));
            if(!url.IsLoopback && secret.Length==0)throw new ArgumentException("请填写此服务地址对应的 API Key。");
            var cfg=new Dictionary<string,object>{{"endpoint",url.AbsoluteUri},{"model",model},{"protectedKey",secret}};
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            string tmp=path+"."+Guid.NewGuid().ToString("N")+".tmp";
            try {
                File.WriteAllText(tmp,json.Serialize(cfg),Encoding.UTF8);
                if(File.Exists(path))File.Replace(tmp,path,null);else File.Move(tmp,path);
            } finally {if(File.Exists(tmp))File.Delete(tmp);}
            return Public(cfg);
        }
        static string StatusMessage(HttpStatusCode status) {
            switch((int)status){
                case 400: return "请核对模型 ID 和 Chat Completions 协议。";
                case 401: case 403:return "请检查 API Key 和模型访问权限。";
                case 402:return "账户余额不足，请检查服务商计费。";
                case 404:return "请检查 API 地址及模型 ID。";
                case 429:return "服务商限流或额度已用完。";
                default:return "请检查模型服务状态。";
            }
        }
        async Task<object> Analyze(string snapshot,int id) {
            if(running!=null)throw new ArgumentException("已有分析正在进行。");
            var cfg=Load();
            string model=Read(cfg,"model"),secret=Read(cfg,"protectedKey");
            if(model.Length==0)throw new ArgumentException("请先配置模型接口。");
            if(snapshot.Length>60000)throw new ArgumentException("行情摘要超出大小限制。");
            var source=new CancellationTokenSource();running=source;runningId=id;
            try {
                using(var req=new HttpRequestMessage(HttpMethod.Post,Endpoint(Read(cfg,"endpoint")))){
                    if(secret.Length>0){
                        var bytes=ProtectedData.Unprotect(Convert.FromBase64String(secret),null,DataProtectionScope.CurrentUser);
                        try{req.Headers.Authorization=new AuthenticationHeaderValue("Bearer",Encoding.UTF8.GetString(bytes));}finally{Array.Clear(bytes,0,bytes.Length);}
                    }
                    var body=new {model=model,stream=false,messages=new[]{new {role="system",content=Instructions},new {role="user",content=snapshot}}};
                    req.Content=new StringContent(json.Serialize(body),Encoding.UTF8,"application/json");
                    using(var res=await client.SendAsync(req,source.Token)){
                        if(!res.IsSuccessStatusCode)throw new ArgumentException("模型服务 HTTP "+(int)res.StatusCode+"。"+StatusMessage(res.StatusCode));
                        string content=await res.Content.ReadAsStringAsync();
                        try{
                            var response=json.Deserialize<Dictionary<string,object>>(content);
                            var choice=(Dictionary<string,object>)((System.Collections.IList)response["choices"])[0];
                            var msg=(Dictionary<string,object>)choice["message"];
                            string output=msg["content"] as string;
                            if(String.IsNullOrWhiteSpace(output))throw new FormatException();
                            return new {text=output.Trim(),model=model};
                        }catch(Exception){throw new ArgumentException("模型服务未返回有效的 choices[0].message.content 文本。");}
                    }
                }
            }catch(OperationCanceledException){throw new ArgumentException(source.IsCancellationRequested?"分析已取消。":"模型响应超时，可重新分析。");}
            catch(HttpRequestException){throw new ArgumentException("无法访问模型服务，请检查 API 地址、网络或代理。");}
            finally{if(running==source)running=null;source.Dispose();}
        }
        public void Cancel(){if(running!=null){running.Cancel();running=null;}}
        public async Task<object> Handle(string action,Dictionary<string,object> args,int id) {
            switch(action){
                case "ai.config":return Public(Load());
                case "ai.save":Cancel();return Save(args);
                case "ai.clear":Cancel();if(File.Exists(path))File.Delete(path);return Public(Load());
                case "ai.analyze":return await Analyze(json.Serialize(args["snapshot"]),id);
                case "ai.cancel":if(runningId==Convert.ToInt32(args["target"]))Cancel();return null;
                default:throw new ArgumentException("未知模型操作。");
            }
        }
        public void Dispose(){Cancel();client.Dispose();}
    }
}
