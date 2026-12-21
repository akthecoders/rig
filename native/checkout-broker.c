/* Separate operator-built Linux guest component. Never link into the
 * folder reader. The launcher must provide exclusive ownership of the
 * disposable volume. flock excludes other brokers, not arbitrary writers.
 */
#if !defined(__linux__) || !defined(RIG_DISPOSABLE_BROKER) || (RIG_DISPOSABLE_BROKER != 1 && RIG_DISPOSABLE_BROKER != 2)
#error "Only build inside the designated disposable checkout broker"
#endif
#define _GNU_SOURCE
#include <node_api.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/fs.h>
#include <linux/openat2.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/xattr.h>
#include <time.h>
#include <unistd.h>

enum { PATH_CAP=768, FILE_CAP=96*1024 };
static int root=-1;
static bool exchanging=false;
static napi_value unavailable(napi_env env) {
    napi_throw_error(env,NULL,"Disposable checkout unavailable.");
    return NULL;
}
static napi_value number(napi_env env,int value) {
    napi_value result;
    if(napi_create_int32(env,value,&result)!=napi_ok)return unavailable(env);
    return result;
}
static napi_value boundary(napi_env env,napi_callback_info info) {
    (void)info;
    return number(env,RIG_DISPOSABLE_BROKER);
}
static bool string(napi_env env,napi_value value,char *dest) {
    size_t n;
    return napi_get_value_string_utf8(env,value,NULL,0,&n)==napi_ok && n>0 && n<PATH_CAP &&
        napi_get_value_string_utf8(env,value,dest,PATH_CAP,&n)==napi_ok && strlen(dest)==n;
}
static bool owned(const struct stat *s,bool dir) {
    return s->st_uid==geteuid() && !(s->st_mode & 07022) &&
      (dir?S_ISDIR(s->st_mode):S_ISREG(s->st_mode)&&s->st_nlink==1);
}
static bool same(const struct stat *x,const struct stat *y) {
    return x->st_dev==y->st_dev && x->st_ino==y->st_ino && x->st_mode==y->st_mode &&
      x->st_uid==y->st_uid && x->st_gid==y->st_gid && x->st_nlink==y->st_nlink;
}
static bool same_file(int parent,const char *name,const struct stat *expected) {
    struct stat current;
    return !fstatat(parent,name,&current,AT_SYMLINK_NOFOLLOW)&&same(&current,expected);
}
static bool version(const struct stat *x,const struct stat *y) {
    return same(x,y)&&x->st_size==y->st_size&&x->st_ctim.tv_sec==y->st_ctim.tv_sec&&
      x->st_ctim.tv_nsec==y->st_ctim.tv_nsec&&x->st_mtim.tv_sec==y->st_mtim.tv_sec&&
      x->st_mtim.tv_nsec==y->st_mtim.tv_nsec;
}
static int confined(const char *path,bool dir) {
    if(root<0||!path[0]||path[0]=='/')return -1;
    struct open_how how={.flags=O_CLOEXEC|(dir?O_RDONLY|O_DIRECTORY:O_PATH),
        .resolve=RESOLVE_BENEATH|RESOLVE_NO_SYMLINKS|RESOLVE_NO_MAGICLINKS|RESOLVE_NO_XDEV};
    int fd=(int)syscall(SYS_openat2,root,path,&how,sizeof(how));
    if(fd<0)return -1;
    struct stat before,after;
    if(fstat(fd,&before)||!owned(&before,dir)){close(fd);return -1;}
    if(dir)return fd;
    char ref[64];
    snprintf(ref,sizeof(ref),"/proc/self/fd/%d",fd);
    int reader=open(ref,O_RDONLY|O_CLOEXEC|O_NONBLOCK|O_NOCTTY);
    close(fd);
    if(reader<0)return -1;
    if(fstat(reader,&after)||!version(&before,&after)){close(reader);return -1;}
    return reader;
}
static napi_value acquire(napi_env env,napi_callback_info info) {
    napi_value arg;
    size_t n=1;
    char path[PATH_CAP];
    struct stat s;
    if(root>=0||!geteuid()||getuid()!=geteuid()||getgid()!=getegid()||
       napi_get_cb_info(env,info,&n,&arg,NULL,NULL)!=napi_ok||n!=1||!string(env,arg,path)||
       path[0]!='/'||!path[1])return unavailable(env);
    struct open_how how={.flags=O_RDONLY|O_CLOEXEC|O_DIRECTORY,.resolve=RESOLVE_NO_SYMLINKS|RESOLVE_NO_MAGICLINKS};
#if RIG_DISPOSABLE_BROKER == 2
    /* A separately built qualification binary cannot name another root.
     * Neither the worktree nor its parent can be a separate host mount. */
    if(strcmp(path,"/rig-qualification/checkout"))return unavailable(env);
    how.resolve|=RESOLVE_NO_XDEV;
    int parent=(int)syscall(SYS_openat2,AT_FDCWD,"/rig-qualification",&how,sizeof(how));
    if(parent<0)return unavailable(env);
    bool safe=!fstat(parent,&s)&&owned(&s,true)&&(s.st_mode&07777)==0700;
    close(parent);
    if(!safe)return unavailable(env);
#else
    if(!strncmp(path,"/rig-qualification/",19)||!strcmp(path,"/rig-qualification"))return unavailable(env);
#endif
    int fd=(int)syscall(SYS_openat2,AT_FDCWD,path,&how,sizeof(how));
    if(fd<0)return unavailable(env);
    if(fstat(fd,&s)||!owned(&s,true)||(s.st_mode&07777)!=0700||
       flock(fd,LOCK_EX|LOCK_NB)||fsync(fd)){close(fd);return unavailable(env);}
    root=fd;
    return number(env,root);
}
static napi_value release(napi_env env,napi_callback_info info) {
    (void)info;
    if(root<0||exchanging)return unavailable(env);
    int file=root;
    root=-1;
    return number(env,close(file));
}
static napi_value entry(napi_env env,napi_callback_info info) {
    napi_value args[2];
    size_t n=2;
    char path[PATH_CAP];
    bool dir;
    if(napi_get_cb_info(env,info,&n,args,NULL,NULL)!=napi_ok||n!=2||!string(env,args[0],path)||
       napi_get_value_bool(env,args[1],&dir)!=napi_ok)return unavailable(env);
    int fd=confined(path,dir);
    return fd<0?unavailable(env):number(env,fd);
}
/* Include hidden and untracked names. Unsupported entries invalidate the
 * entire observation, unlike the intentionally filtered folder browser. */
static napi_value names(napi_env env,napi_callback_info info) {
    napi_value arg,list;
    size_t n=1;
    char path[PATH_CAP];
    if(napi_get_cb_info(env,info,&n,&arg,NULL,NULL)!=napi_ok||n!=1||!string(env,arg,path)||
       napi_create_array(env,&list)!=napi_ok)return unavailable(env);
    int fd=confined(path,true);
    if(fd<0)return unavailable(env);
    DIR *dir=fdopendir(fd);
    if(!dir){close(fd);return unavailable(env);}
    unsigned count=0;
    for(;;) {
        errno=0;
        struct dirent *item=readdir(dir);
        if(!item){if(errno)goto fail;break;}
        const char *name=item->d_name;
        if(!strcmp(name,".")||!strcmp(name,".."))continue;
        struct stat s;
        if(count>=2049||fstatat(fd,name,&s,AT_SYMLINK_NOFOLLOW)||!owned(&s,S_ISDIR(s.st_mode)))goto fail;
        napi_value data,kind,row;
        if(napi_create_object(env,&row)!=napi_ok||
           napi_create_buffer_copy(env,strlen(name),name,NULL,&data)!=napi_ok||
           napi_get_boolean(env,S_ISDIR(s.st_mode),&kind)!=napi_ok||
           napi_set_named_property(env,row,"name",data)!=napi_ok||
           napi_set_named_property(env,row,"directory",kind)!=napi_ok||
           napi_set_element(env,list,count++,row)!=napi_ok)goto fail;
    }
    closedir(dir);
    return list;
fail:
    closedir(dir);
    return unavailable(env);
}
static bool exact(int fd,const char *bytes,size_t n) {
    char chunk[4096];
    struct stat s;
    if(fstat(fd,&s)||!owned(&s,false)||s.st_size!=(off_t)n||flistxattr(fd,NULL,0)!=0)return false;
    for(size_t off=0;off<n;){
        size_t len=n-off<sizeof(chunk)?n-off:sizeof(chunk);
        if(pread(fd,chunk,len,(off_t)off)!=(ssize_t)len||memcmp(chunk,bytes+off,len))return false;
        off+=len;
    }
    return true;
}
static bool allowed(const char *path) {
    for(const char *s=path;;s++){
        if((s==path||s[-1]=='/')&&(*s=='.'||*s=='/'||!*s))return false;
        if(!*s)return true;
    }
}
static bool live(uint64_t deadline,uint64_t expiry){
    struct timespec mono,wall;
    if(clock_gettime(CLOCK_MONOTONIC,&mono)||clock_gettime(CLOCK_REALTIME,&wall))return false;
    uint64_t ns=(uint64_t)mono.tv_sec*1000000000+mono.tv_nsec;
    uint64_t ms=(uint64_t)wall.tv_sec*1000+wall.tv_nsec/1000000;
    return ns<deadline&&deadline-ns<=60000000000ULL&&ms<expiry&&expiry-ms<=60000;
}
static napi_value exchange(napi_env env,napi_callback_info info) {
    size_t n=8,from_len,to_len;
    char path[PATH_CAP],stage[PATH_CAP];
    napi_value args[8],global,mark[3],result;
    uint64_t deadline,expiry;
    bool precise;
    void *from,*to;
    bool ok=false,sealed=false,created=false,swapped=false;
    int32_t pinned;
    int parent=-1,candidate=-1,current=-1,again=-1;
    struct stat expected,before,file,after,directory,live_directory;
    if(root<0||exchanging||napi_get_cb_info(env,info,&n,args,NULL,NULL)!=napi_ok||n!=8||
       napi_get_value_bigint_uint64(env,args[6],&deadline,&precise)!=napi_ok||!precise||
       napi_get_value_bigint_uint64(env,args[7],&expiry,&precise)!=napi_ok||!precise||
       !string(env,args[0],path)||!allowed(path)||
       napi_get_value_int32(env,args[1],&pinned)!=napi_ok||fstat(pinned,&expected)||
       !owned(&expected,false)||((expected.st_mode&07777)!=0644&&(expected.st_mode&07777)!=0755)||
       napi_get_buffer_info(env,args[2],&from,&from_len)!=napi_ok||!from_len||from_len>FILE_CAP||
       napi_get_buffer_info(env,args[3],&to,&to_len)!=napi_ok||!to_len||to_len>FILE_CAP||
       !string(env,args[4],stage)||strncmp(stage,".rig-broker-",12)||strlen(stage)!=48||
       strspn(stage+12,"0123456789abcdef-")!=36)return unavailable(env);
    exchanging=true;
    current=confined(path,false);
    if(current<0||fstat(current,&before)||!version(&before,&expected)||!exact(current,from,from_len))goto done;
    char *last=strrchr(path,'/');
    const char *leaf=last?last+1:path;
    if(last)*last='\0';
    const char *folder=last?path:".";
    parent=confined(folder,true);
    if(parent<0||fstat(parent,&directory)||!same_file(parent,leaf,&before))goto done;
    if(!live(deadline,expiry))goto done;
    candidate=openat(parent,stage,O_CREAT|O_EXCL|O_CLOEXEC|O_NOFOLLOW|O_RDWR,0600);
    if(candidate<0||fstat(candidate,&file)||!owned(&file,false))goto done;
    created=true;
    if(file.st_gid!=before.st_gid||write(candidate,to,to_len)!=(ssize_t)to_len||
       fchmod(candidate,before.st_mode&0777)||fsync(candidate)||fstat(candidate,&file)||
       !exact(candidate,to,to_len)||fsync(parent))goto done;
    /* The private journal binds the staged inode before the only rename.
     * A failed/throwing approval callback can never release the exchange. */
    if(napi_get_global(env,&global)!=napi_ok||napi_create_int32(env,candidate,&mark[0])!=napi_ok||
       napi_create_int32(env,parent,&mark[1])!=napi_ok||
       napi_get_boolean(env,false,&mark[2])!=napi_ok||
       napi_call_function(env,global,args[5],3,mark,&result)!=napi_ok||
       napi_get_value_bool(env,result,&sealed)!=napi_ok||!sealed)goto done;
    again=confined(folder,true);
    if(again<0||fstat(again,&live_directory)||!same(&directory,&live_directory)||
       fstat(current,&after)||!version(&after,&before)||!exact(current,from,from_len)||
       fstat(candidate,&after)||!version(&after,&file)||!exact(candidate,to,to_len)||
       !same_file(parent,leaf,&before)||!same_file(parent,stage,&file))goto done;
    if(!live(deadline,expiry)||syscall(SYS_renameat2,parent,stage,parent,leaf,RENAME_EXCHANGE))goto done;
    swapped=true;
    if(fsync(parent)||!same_file(parent,stage,&before)||!same_file(parent,leaf,&file)||
       !exact(current,from,from_len)||!exact(candidate,to,to_len))goto done;
    /* A revocation or interruption here leaves both durable, witnessed
     * sides for separately authorized recovery. Never exchange back. */
    if(napi_get_boolean(env,true,&mark[2])!=napi_ok||
       napi_call_function(env,global,args[5],3,mark,&result)!=napi_ok||
       napi_get_value_bool(env,result,&sealed)!=napi_ok||!sealed||
       !same_file(parent,stage,&before)||!same_file(parent,leaf,&file)||
       !exact(current,from,from_len)||!exact(candidate,to,to_len)||!live(deadline,expiry))goto done;
    if(unlinkat(parent,stage,0)||fsync(parent))goto done;
    ok=true;
done:
    if(created&&!swapped&&same_file(parent,stage,&file)) {
        if(!unlinkat(parent,stage,0))fsync(parent);
    }
    if(again>=0)close(again);
    if(current>=0)close(current);
    if(candidate>=0)close(candidate);
    if(parent>=0)close(parent);
    exchanging=false;
    return ok?number(env,1):unavailable(env);
}
/* Recovery of a sealed sibling only. Never remove the selected name or
 * enumerate potential candidates. The signed review pins both sides. */
static napi_value discard(napi_env env,napi_callback_info info) {
    napi_value args[9];
    size_t n=9,keep_len,remove_len;
    char path[PATH_CAP],stage[PATH_CAP];
    int32_t current,temporary,dir;
    struct stat selected,other,expected,actual,again;
    uint64_t deadline,expiry;
    bool precise;
    void *keep,*remove;
    if(root<0||exchanging||napi_get_cb_info(env,info,&n,args,NULL,NULL)!=napi_ok||n!=9||
       !string(env,args[0],path)||!allowed(path)||
       napi_get_value_int32(env,args[1],&current)!=napi_ok||fstat(current,&selected)||
       napi_get_value_int32(env,args[2],&temporary)!=napi_ok||fstat(temporary,&other)||
       napi_get_value_int32(env,args[3],&dir)!=napi_ok||fstat(dir,&expected)||
       !owned(&selected,false)||!owned(&other,false)||!owned(&expected,true)||
       selected.st_ino==other.st_ino||selected.st_mode!=other.st_mode||selected.st_gid!=other.st_gid||
       ((selected.st_mode&07777)!=0644&&(selected.st_mode&07777)!=0755)||
       !string(env,args[4],stage)||strncmp(stage,".rig-broker-",12)||strlen(stage)!=48||
       strspn(stage+12,"0123456789abcdef-")!=36||
       napi_get_buffer_info(env,args[5],&keep,&keep_len)!=napi_ok||!keep_len||keep_len>FILE_CAP||
       napi_get_buffer_info(env,args[6],&remove,&remove_len)!=napi_ok||!remove_len||remove_len>FILE_CAP||
       napi_get_value_bigint_uint64(env,args[7],&deadline,&precise)!=napi_ok||!precise||
       napi_get_value_bigint_uint64(env,args[8],&expiry,&precise)!=napi_ok||!precise)return unavailable(env);
    char *last=strrchr(path,'/');
    const char *leaf=last?last+1:path;
    if(last)*last='\0';
    int parent=confined(last?path:".",true);
    if(parent<0)return unavailable(env);
    bool ok=!fstat(parent,&actual)&&version(&actual,&expected)&&
        exact(current,keep,keep_len)&&exact(temporary,remove,remove_len)&&
        !fstat(current,&again)&&version(&again,&selected)&&
        !fstat(temporary,&again)&&version(&again,&other)&&
        same_file(parent,leaf,&selected)&&same_file(parent,stage,&other)&&
        live(deadline,expiry)&&!unlinkat(parent,stage,0)&&!fsync(parent)&&
        same_file(parent,leaf,&selected)&&exact(current,keep,keep_len);
    close(parent);
    return ok?number(env,1):unavailable(env);
}
NAPI_MODULE_INIT(){
    napi_property_descriptor methods[]={
        {.utf8name="boundary",.method=boundary},
        {.utf8name="acquire",.method=acquire},{.utf8name="release",.method=release},
        {.utf8name="entry",.method=entry},{.utf8name="names",.method=names},
        {.utf8name="exchange",.method=exchange},{.utf8name="discard",.method=discard}
    };
    if(napi_define_properties(env,exports,sizeof(methods)/sizeof(*methods),methods)!=napi_ok)return unavailable(env);
    return exports;
}
