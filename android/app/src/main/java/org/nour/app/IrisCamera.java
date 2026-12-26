package org.nour.app;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;

// Reader for the AI-Thinker sketch's GET / response. No DNS, redirects or credentials.
final class IrisCamera {
 static String address(String raw) {
   String ip=raw.trim().replaceFirst("(?i)^http://","").replaceFirst("/$","");
   if(!ip.matches("[0-9]{1,3}(\\.[0-9]{1,3}){3}"))throw new IllegalArgumentException();
   String[] fields=ip.split("\\.");
   for(String f:fields)if(Integer.parseInt(f)>255||(f.length()>1&&f.startsWith("0")))throw new IllegalArgumentException();
   int a=Integer.parseInt(fields[0]),b=Integer.parseInt(fields[1]);
   if(a!=10 && !(a==172&&b>=16&&b<=31) && !(a==192&&b==168))throw new IllegalArgumentException();
   return ip;
 }
 static byte[] capture(String input)throws IOException {
   String ip=address(input);
   try(Socket s=new Socket()){
     s.connect(new InetSocketAddress(ip,80),2200);
     s.setSoTimeout(2800);
     String req="GET / HTTP/1.1\r\nHost: "+ip+"\r\nAccept: multipart/x-mixed-replace\r\nConnection: close\r\n\r\n";
     s.getOutputStream().write(req.getBytes(StandardCharsets.US_ASCII));
     return read(new BufferedInputStream(s.getInputStream()));
   }
 }
 private static String line(InputStream stream)throws IOException{
   StringBuilder b=new StringBuilder();
   while(b.length()<1024){
     int n=stream.read();
     if(n<0)throw new EOFException();
     if(n==10)return b.toString().trim();
     b.append((char)n);
   }
   throw new IOException("Header too long");
 }
 private static Map<String,String> headers(InputStream stream)throws IOException{
   Map<String,String> h=new HashMap<>();
   for(int i=0;i<40;i++){
     String l=line(stream);
     if(l.isEmpty())return h;
     int sep=l.indexOf(':');
     if(sep<1)throw new IOException("Missing header");
     h.put(l.substring(0,sep).toLowerCase(Locale.ROOT),l.substring(sep+1).trim().toLowerCase(Locale.ROOT));
   }
   throw new IOException("Too many fields");
 }
 private static class Body extends InputStream {
   final InputStream source;
   final boolean chunked;
   final long start=System.nanoTime();
   int remaining=0, count=0;
   Body(InputStream in,boolean chunked){source=in;this.chunked=chunked;}
   public int read()throws IOException{
     if(++count>2100000 || (count%256==0&&System.nanoTime()-start>5500000000L))throw new IOException("Frame limit");
     if(chunked&&remaining==0){
       String n=line(source);
       if(n.isEmpty())n=line(source);
       if(!n.matches("[0-9A-Fa-f]{1,7}"))throw new IOException("Invalid chunk");
       remaining=Integer.parseInt(n,16);
       if(remaining==0)throw new EOFException();
     }
     if(chunked)remaining--;
     int b=source.read();
     if(b<0)throw new EOFException();
     return b;
   }
 }
 static byte[] read(InputStream input)throws IOException{
   if(!line(input).matches("HTTP/1[.][01] 200( .*)?"))throw new IOException("HTTP failure");
   Map<String,String> h=headers(input);
   if(!h.getOrDefault("content-type","").startsWith("multipart/x-mixed-replace"))throw new IOException("Expected MJPEG");
   Body body=new Body(input,"chunked".equals(h.get("transfer-encoding")));
   // The single-buffer variant may hold a picture from long before the command.
   for(int i=0;i<2;i++){
     String delimiter=line(body);
     if(delimiter.isEmpty())delimiter=line(body);
     if(!"--frame".equals(delimiter))throw new IOException("Bad boundary");
     Map<String,String> part=headers(body);
     String len=part.getOrDefault("content-length","");
     if(!"image/jpeg".equals(part.get("content-type"))||!len.matches("[0-9]{1,7}"))throw new IOException("Bad JPEG header");
     int n=Integer.parseInt(len);
     if(n<100||n>1000000)throw new IOException("Invalid size");
     byte[] frame=new byte[n];
     for(int j=0;j<n;j++)frame[j]=(byte)body.read();
     if(frame[0]!=-1||frame[1]!=-40||frame[n-2]!=-1||frame[n-1]!=-39)throw new IOException("Invalid JPEG");
     if(i==1)return frame;
   }
   throw new EOFException();
 }
}
