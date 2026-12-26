package org.nour.app;
import org.java_websocket.*;
import org.java_websocket.server.*;
import org.java_websocket.handshake.*;
import org.java_websocket.drafts.*;
import org.java_websocket.extensions.*;
import org.json.JSONObject;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import java.net.InetSocketAddress;
import java.nio.*;
import java.io.*;
import java.security.*;
import javax.crypto.*;
import javax.crypto.spec.*;

class Hub extends WebSocketServer {
 final Main app;
 final String id;
 final byte[] key;
 final Map<String,WebSocket> clients=new ConcurrentHashMap<>();
 final Map<WebSocket,byte[]> pending=new ConcurrentHashMap<>();
 final ScheduledExecutorService timer=Executors.newSingleThreadScheduledExecutor();
 final AtomicInteger generation=new AtomicInteger();
 final ByteArrayOutputStream clip=new ByteArrayOutputStream();
 volatile int buffered;
 volatile boolean closed;
 Hub(Main a,String label){
   super(new InetSocketAddress(8765),2,Collections.singletonList(new Draft_6455(Collections.<IExtension>emptyList(),Collections.singletonList(new org.java_websocket.protocols.Protocol("")),3000000)));
   app=a;String[] fields=label.split(":");
   id=fields[1]; key=Base64.getUrlDecoder().decode(fields[2]);
   if(!fields[0].equals("sg1")||!id.matches("[A-Za-z0-9_-]{1,64}")||key.length!=32)throw new IllegalArgumentException();
   setConnectionLostTimeout(5);setReuseAddr(true);
 }
 void event(String t,String d){if(!closed)app.emit(t,d);}
 public void onStart(){event("ready",id);}
 public void onError(WebSocket c,Exception e){if(c==null)event("error","Wi-Fi server error / خطأ في الاتصال");}
 public void onOpen(WebSocket c,ClientHandshake h){
   if(!h.getResourceDescriptor().matches("/(main|cam)")||pending.size()>6){c.close(4001);return;}
   byte[] n=new byte[16];new SecureRandom().nextBytes(n);pending.put(c,n);
   c.send("{\"t\":\"challenge\",\"proto\":1,\"nonce\":\""+Base64.getEncoder().encodeToString(n)+"\"}");
   timer.schedule(()->{if(pending.remove(c)!=null)c.close(4001);},5,TimeUnit.SECONDS);
 }
 public void onClose(WebSocket c,int code,String reason,boolean remote){
   pending.remove(c);
   for(String b:new String[]{"main","cam"})if(clients.remove(b,c))event(b,"off");
 }
 public void onMessage(WebSocket c,String raw){
   try{
     if(raw.length()>4096)throw new IOException();
     JSONObject o=new JSONObject(raw);String b=c.getResourceDescriptor().substring(1);
     byte[] n=pending.remove(c);
     if(n!=null){
       Mac mac=Mac.getInstance("HmacSHA256");
       mac.init(new SecretKeySpec(key,"HmacSHA256"));mac.update(n);
       if(!"hello".equals(o.getString("t"))||!id.equals(o.getString("device_id"))||o.getInt("proto")!=1||
          !b.equals(o.getString("board"))||!MessageDigest.isEqual(mac.doFinal(b.getBytes("UTF-8")),Base64.getDecoder().decode(o.getString("auth"))))throw new IOException();
       WebSocket old=clients.put(b,c);if(old!=null)old.close();
       String proof="";
       if(b.equals("main")&&o.has("irisNonce")){
         byte[] nonce=Base64.getDecoder().decode(o.getString("irisNonce"));
         if(nonce.length!=16)throw new IOException();
         mac.update(nonce);
         proof=",\"proof\":\""+Base64.getEncoder().encodeToString(mac.doFinal("phone".getBytes("UTF-8")))+"\"";
       }
       c.send("{\"t\":\"welcome\",\"time_ms\":"+System.currentTimeMillis()+proof+"}");event(b,"on");return;
     }
     if(clients.get(b)!=c)throw new IOException();
     if(b.equals("main")&&"audio_status".equals(o.optString("t")))buffered=o.optInt("buffered_ms");
     else event(b,raw);
   }catch(Exception e){c.close(4001);}
 }
 public synchronized void onMessage(WebSocket c,ByteBuffer buf){
   if(buf.remaining()<9){c.close(4002);return;}
   buf.order(ByteOrder.LITTLE_ENDIAN);
   int t=buf.get(),flags=buf.get(),seq=buf.getShort()&65535;buf.getInt();
   byte[] data=new byte[buf.remaining()];buf.get(data);
   if(t==1&&clients.get("cam")==c&&data.length>100&&data[0]==-1&&data[1]==-40&&data[data.length-1]==-39)
     event("jpeg",seq+":"+Base64.getEncoder().encodeToString(data));
   else if(t==2&&clients.get("main")==c&&data.length==640){
      if((flags&2)!=0)clip.reset();
      if(clip.size()>=960000){clip.reset();c.close(4002);return;}
      clip.write(data,0,640);
      if((flags&1)!=0){event("pcm",Base64.getEncoder().encodeToString(clip.toByteArray()));clip.reset();}
   }else c.close(4002);
 }
 void command(String board,String json){
   if(json.contains("audio_stop"))generation.incrementAndGet();
   WebSocket c=clients.get(board);
   try{if(c!=null&&c.isOpen())c.send(json);}catch(Exception e){event("error","Disconnected / انقطع الاتصال");}
 }
 void play(String b64){
   int task=generation.incrementAndGet();
   new Thread(()->{
     byte[] pcm=Base64.getDecoder().decode(b64);
     WebSocket c=clients.get("main");buffered=0;
     try{
       for(int i=0;i<pcm.length&&task==generation.get()&&c!=null&&c.isOpen();i+=640){
         ByteBuffer f=ByteBuffer.allocate(648).order(ByteOrder.LITTLE_ENDIAN);
         f.put((byte)3).put((byte)((i==0?2:0)|(i+640>=pcm.length?1:0))).putShort((short)(i/640)).putInt(0);
         f.put(pcm,i,Math.min(640,pcm.length-i));c.send(f.array());
         Thread.sleep(buffered>500?30:buffered<200?16:20);
       }
     }catch(Exception e){event("error","Speaker disconnected / انقطع الصوت");}
   }).start();
 }
 void shutdown(){closed=true;generation.incrementAndGet();timer.shutdownNow();new Thread(()->{try{stop(500);}catch(Exception ignored){}}).start();}
}
