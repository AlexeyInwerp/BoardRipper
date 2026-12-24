import { useEffect, useState, type CSSProperties } from 'react';

type AdminUser = { id: number; username: string; role: string; role_id: number; enabled: boolean; created_at: string };
type AdminRole = { id:number; name:string; description:string; system:boolean; permissions:string[] };
type PermissionCatalog = Record<string,string>;
type ACLRule = { id:number; subject_type:string; subject_id:string; resource_path:string; permission:string; effect:string; inherit:boolean };
type AuditEvent = { id: number; occurred_at: string; username: string; role: string; source_ip: string; action: string; resource: string; result_code: number };

const panel: CSSProperties = {
  position: 'fixed', zIndex: 21000, inset: 0, padding: 22, display: 'grid', placeItems: 'center',
  background: '#020617bb', color: 'var(--text, #f8fafc)',
};
const card: CSSProperties = {
  width: 'min(100%, 1050px)', maxHeight: '90vh', overflow: 'auto', padding: 22,
  borderRadius: 14, border: '1px solid var(--border, #475569)', background: 'var(--panel, #111827)',
  boxShadow: '0 24px 90px #0009', display: 'grid', gap: 16,
};
const table: CSSProperties = { width: '100%', borderCollapse: 'collapse', fontSize: 12 };
const cell: CSSProperties = { padding: '8px 9px', borderBottom: '1px solid var(--border, #334155)', textAlign: 'left', verticalAlign: 'top' };

export function CentralAdminPanel({ role }: { role: string }) {
  const [open,setOpen]=useState(false);
  const [users,setUsers]=useState<AdminUser[]>([]);
  const [events,setEvents]=useState<AuditEvent[]>([]);
  const [auditUsername,setAuditUsername]=useState("");
  const [auditAction,setAuditAction]=useState("");
  const [auditResult,setAuditResult]=useState("");
  const [aclRules,setAclRules]=useState<ACLRule[]>([]);
  const [aclSubjectType,setAclSubjectType]=useState("role");
  const [aclSubjectID,setAclSubjectID]=useState("user");
  const [aclPath,setAclPath]=useState("*");
  const [aclPermission,setAclPermission]=useState("read");
  const [aclEffect,setAclEffect]=useState("allow");
  const [aclInherit,setAclInherit]=useState(true);
  const [roles,setRoles]=useState<AdminRole[]>([]);
  const [permissionCatalog,setPermissionCatalog]=useState<PermissionCatalog>({});
  const [roleName,setRoleName]=useState('');
  const [roleDescription,setRoleDescription]=useState('');
  const [rolePermissions,setRolePermissions]=useState<string[]>([]);
  const [editingRoleId,setEditingRoleId]=useState<number|null>(null);
  const [passwords,setPasswords]=useState<Record<number,string>>({});
  const [newUsername,setNewUsername]=useState('');
  const [newPassword,setNewPassword]=useState('');
  const [createFolder,setCreateFolder]=useState('');
  const [moveFrom,setMoveFrom]=useState('');
  const [moveTo,setMoveTo]=useState('');
  const [deleteFolder,setDeleteFolder]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');

  async function load() {
    setBusy(true); setError('');
    try {
      const [ur,ar,rr,cr]=await Promise.all([
        fetch('/api/central/users',{cache:'no-store'}),
        fetch('/api/central/audit?limit=200',{cache:'no-store'}),
        fetch('/api/central/roles',{cache:'no-store'}),
        fetch('/api/central/vault-acl',{cache:'no-store'}),
      ]);
      if (!ur.ok || !ar.ok || !rr.ok || !cr.ok) throw new Error('Unable to load Central LAN administration data.');
      const u=await ur.json() as {users:AdminUser[]};
      const a=await ar.json() as {events:AuditEvent[]};
      const r=await rr.json() as {roles:AdminRole[];available_permissions:PermissionCatalog};
      const acl=await cr.json() as {rules:ACLRule[]};
      setUsers(u.users); setEvents(a.events); setRoles(r.roles); setPermissionCatalog(r.available_permissions); setAclRules(acl.rules);
    } catch(e) { setError(e instanceof Error ? e.message : 'Administration request failed.'); }
    finally { setBusy(false); }
  }

  useEffect(()=>{ if(open) void load(); },[open]);

  async function filterAudit() {
    setBusy(true); setError('');
    try {
      const params=new URLSearchParams({limit:'200'});
      if(auditUsername.trim()) params.set('username',auditUsername.trim());
      if(auditAction.trim()) params.set('action',auditAction.trim());
      if(auditResult) params.set('result',auditResult);
      const response=await fetch('/api/central/audit?'+params.toString(),{cache:'no-store'});
      if(!response.ok) throw new Error('Unable to filter audit activity.');
      const data=await response.json() as {events:AuditEvent[]};
      setEvents(data.events);
    } catch(e) { setError(e instanceof Error ? e.message : 'Audit filter failed.'); }
    finally { setBusy(false); }
  }

  async function createUser() {
    if(newUsername.trim().length<3 || newPassword.length<12) { setError('Enter a username (at least 3 characters) and password (at least 12 characters).'); return; }
    setBusy(true); setError('');
    try {
      const response=await fetch('/api/central/users',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:newUsername.trim(),password:newPassword})});
      if(!response.ok) throw new Error(await response.text() || 'User creation failed.');
      setNewUsername(''); setNewPassword(''); await load();
    } catch(e) { setError(e instanceof Error ? e.message : 'User creation failed.'); setBusy(false); }
  }

  async function createRole() {
    if(roleName.trim().length<2) { setError('Role name must contain at least 2 characters.'); return; }
    setBusy(true); setError('');
    try {
      const response=await fetch('/api/central/roles',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:roleName.trim(),description:roleDescription.trim(),permissions:rolePermissions})});
      if(!response.ok) throw new Error(await response.text() || 'Role creation failed.');
      setRoleName(''); setRoleDescription(''); setRolePermissions([]); await load();
    } catch(e) { setError(e instanceof Error ? e.message : 'Role creation failed.'); setBusy(false); }
  }

  function beginEditRole(role:AdminRole) {
    if (role.name==='super_admin') return;
    setEditingRoleId(role.id);
    setRoleName(role.name);
    setRoleDescription(role.description);
    setRolePermissions(role.permissions);
  }

  async function saveRolePermissions() {
    if (editingRoleId===null) return;
    setBusy(true); setError('');
    try {
      const response=await fetch('/api/central/roles/'+editingRoleId+'/permissions',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({permissions:rolePermissions})});
      if(!response.ok) throw new Error(await response.text() || 'Role permission update failed.');
      setEditingRoleId(null); setRoleName(''); setRoleDescription(''); setRolePermissions([]);
      await load();
    } catch(e) { setError(e instanceof Error ? e.message : 'Role permission update failed.'); setBusy(false); }
  }

  async function assignRole(user:AdminUser,roleID:number) {
    setBusy(true); setError('');
    try {
      const response=await fetch('/api/central/users/'+user.id+'/role',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({role_id:roleID})});
      if(!response.ok) throw new Error(await response.text() || 'Role assignment failed.');
      await load();
    } catch(e) { setError(e instanceof Error ? e.message : 'Role assignment failed.'); setBusy(false); }
  }

  async function setEnabled(user:AdminUser) {
    setBusy(true); setError('');
    try {
      const response=await fetch('/api/central/users/'+user.id,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled:!user.enabled})});
      if(!response.ok) throw new Error(await response.text() || 'User update failed.');
      await load();
    } catch(e) { setError(e instanceof Error ? e.message : 'User update failed.'); setBusy(false); }
  }

  async function saveACLRule() {
    if(!aclPath.trim() || !aclSubjectID.trim()) { setError('Enter a subject and Vault-relative path.'); return; }
    setBusy(true); setError('');
    try {
      const response=await fetch('/api/central/vault-acl',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subject_type:aclSubjectType,subject_id:aclSubjectID.trim(),resource_path:aclPath.trim(),permission:aclPermission,effect:aclEffect,inherit:aclInherit})});
      if(!response.ok) throw new Error(await response.text() || 'ACL rule could not be saved.');
      await load();
    } catch(e) { setError(e instanceof Error ? e.message : 'ACL rule could not be saved.'); setBusy(false); }
  }

  async function deleteACLRule(id:number) {
    setBusy(true); setError('');
    try {
      const response=await fetch('/api/central/vault-acl/'+id,{method:'DELETE'});
      if(!response.ok) throw new Error(await response.text() || 'ACL rule could not be deleted.');
      await load();
    } catch(e) { setError(e instanceof Error ? e.message : 'ACL rule could not be deleted.'); setBusy(false); }
  }

  async function folderAction(method:string,payload:Record<string,string>) {
    setBusy(true); setError('');
    try {
      const response=await fetch('/api/vault/folders',{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      if(!response.ok) throw new Error(await response.text() || 'Vault folder operation failed.');
      setCreateFolder(''); setMoveFrom(''); setMoveTo(''); setDeleteFolder('');
      await load();
    } catch(e) { setError(e instanceof Error ? e.message : 'Vault folder operation failed.'); setBusy(false); }
  }

  async function resetPassword(user:AdminUser) {
    const password=passwords[user.id] || '';
    if(password.length<12) { setError('New passwords must contain at least 12 characters.'); return; }
    setBusy(true); setError('');
    try {
      const response=await fetch('/api/central/users/'+user.id,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({password})});
      if(!response.ok) throw new Error(await response.text() || 'Password reset failed.');
      setPasswords(old=>({...old,[user.id]:''}));
      await load();
    } catch(e) { setError(e instanceof Error ? e.message : 'Password reset failed.'); setBusy(false); }
  }

  if(role!=='super_admin') return null;
  return <>
    <button onClick={()=>setOpen(true)} style={{border:'1px solid #64748b',borderRadius:6,padding:'5px 8px',cursor:'pointer',background:'#1e293b',color:'white'}}>Administration</button>
    {open && <div style={panel} role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setOpen(false);}}>
      <section style={card} role="dialog" aria-modal="true" aria-labelledby="central-admin-title">
        <header style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:12}}>
          <div><div style={{fontSize:10,letterSpacing:1.5,color:'#60a5fa',fontWeight:800}}>SUPER ADMIN</div><h2 id="central-admin-title" style={{margin:'5px 0'}}>Central administration</h2></div>
          <div style={{display:'flex',gap:8}}><button disabled={busy} onClick={()=>void load()}>Refresh</button><button onClick={()=>setOpen(false)}>Close</button></div>
        </header>
        <p style={{margin:0,fontSize:12,color:'var(--text-secondary, #9ca3af)'}}>Dynamic user accounts. The initial setup creates the owner account structure; additional Users can be added here. Disabling an account or resetting its password revokes all active sessions for that account.</p>
        {error && <div role="alert" style={{padding:10,borderRadius:7,background:'#7f1d1d33',color:'#fca5a5',fontSize:12}}>{error}</div>}
        <section style={{display:'grid',gap:8}}>
          <h3 style={{margin:0,fontSize:14}}>Accounts ({users.length})</h3>
          <div style={{display:'flex',gap:7,flexWrap:'wrap'}}>
            <input value={newUsername} onChange={e=>setNewUsername(e.target.value)} placeholder="New username" autoComplete="off" style={{flex:'1 1 160px',minWidth:0,padding:8,borderRadius:6,border:'1px solid #475569',background:'#0f172a',color:'white'}} />
            <input type="password" value={newPassword} onChange={e=>setNewPassword(e.target.value)} placeholder="Temporary password (12+ characters)" autoComplete="new-password" style={{flex:'1 1 240px',minWidth:0,padding:8,borderRadius:6,border:'1px solid #475569',background:'#0f172a',color:'white'}} />
            <button disabled={busy || !newUsername.trim() || newPassword.length<12} onClick={()=>void createUser()}>Create user</button>
          </div>
          <div style={{overflowX:'auto'}}>
            <table style={table}><thead><tr>{['Username','Role','Status','Reset password','Actions'].map(x=><th key={x} style={cell}>{x}</th>)}</tr></thead>
              <tbody>{users.map(u=><tr key={u.id}>
                <td style={cell}>{u.username}</td><td style={cell}>{u.role}</td><td style={cell}>{u.enabled?'Enabled':'Disabled'}</td>
                <td style={cell}>{u.role==='user' ? <div style={{display:'flex',gap:5,minWidth:220}}>
                  <input type="password" value={passwords[u.id]||''} onChange={e=>setPasswords(old=>({...old,[u.id]:e.target.value}))} placeholder="12+ characters" style={{minWidth:0,width:'100%',padding:6,borderRadius:5,border:'1px solid #475569',background:'#0f172a',color:'white'}} />
                  <button disabled={busy} onClick={()=>void resetPassword(u)}>Reset</button>
                </div> : 'Managed by owner'}</td>
                <td style={cell}>{u.role==='user' ? <button disabled={busy} onClick={()=>void setEnabled(u)}>{u.enabled?'Disable':'Enable'}</button> : 'Protected'}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </section>
        <section style={{display:'grid',gap:10}}>
          <h3 style={{margin:0,fontSize:14}}>Custom roles & permissions</h3>
          <div style={{display:'flex',gap:7,flexWrap:'wrap'}}>
            <input value={roleName} disabled={editingRoleId!==null} onChange={e=>setRoleName(e.target.value)} placeholder="Role name (e.g. boardviewer)" style={{flex:'1 1 180px',minWidth:0,padding:8,borderRadius:6,border:'1px solid #475569',background:'#0f172a',color:'white'}} />
            <input value={roleDescription} disabled={editingRoleId!==null} onChange={e=>setRoleDescription(e.target.value)} placeholder="Description (optional)" style={{flex:'2 1 240px',minWidth:0,padding:8,borderRadius:6,border:'1px solid #475569',background:'#0f172a',color:'white'}} />
            {editingRoleId!==null
              ? <><button disabled={busy} onClick={()=>void saveRolePermissions()}>Save permission changes</button><button disabled={busy} onClick={()=>{setEditingRoleId(null);setRoleName('');setRoleDescription('');setRolePermissions([]);}}>Cancel</button></>
              : <button disabled={busy || roleName.trim().length<2} onClick={()=>void createRole()}>Create role</button>}
          </div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(230px,1fr))',gap:6}}>
            {Object.entries(permissionCatalog).map(([key,description])=><label key={key} style={{display:'flex',gap:8,alignItems:'flex-start',fontSize:12,padding:7,border:'1px solid #334155',borderRadius:6}}>
              <input type="checkbox" checked={rolePermissions.includes(key)} onChange={e=>setRolePermissions(old=>e.target.checked?[...old,key]:old.filter(x=>x!==key))} />
              <span><strong>{key}</strong><br/><span style={{color:'#9ca3af'}}>{description}</span></span>
            </label>)}
          </div>
          <div style={{fontSize:12,color:'#9ca3af'}}>Create a role or edit permissions on an existing role. The Super Admin role is protected; the default User role can be customized.</div>
          <div style={{overflowX:'auto'}}>
            <table style={table}><thead><tr>{['Role','Description','Permissions','Assigned users','Actions'].map(x=><th key={x} style={cell}>{x}</th>)}</tr></thead>
              <tbody>{roles.map(r=><tr key={r.id}><td style={cell}>{r.name}{r.system?' (system)':''}</td><td style={cell}>{r.description}</td><td style={cell}>{r.permissions.join(', ')||'No permissions'}</td><td style={cell}>{users.filter(u=>u.role_id===r.id).length}</td><td style={cell}><button disabled={busy || r.name==='super_admin'} onClick={()=>beginEditRole(r)}>{r.name==='super_admin'?'Protected':'Edit permissions'}</button></td></tr>)}</tbody>
            </table>
          </div>
          <div style={{display:'grid',gap:6}}>
            <strong style={{fontSize:12}}>Assign role to user</strong>
            {users.filter(u=>u.role!=='super_admin').map(u=><div key={u.id} style={{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap'}}>
              <span style={{fontSize:12,minWidth:120}}>{u.username}</span>
              <select aria-label={'Role for '+u.username} value={u.role_id} disabled={busy} onChange={e=>void assignRole(u,Number(e.target.value))} style={{padding:7,borderRadius:6,border:'1px solid #475569',background:'#0f172a',color:'white'}}>
                {roles.filter(r=>r.name!=='super_admin').map(r=><option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
            </div>)}
          </div>
        </section>
        <section style={{display:'grid',gap:10}}>
          <h3 style={{margin:0,fontSize:14}}>Vault file & folder permissions</h3>
          <p style={{margin:0,fontSize:12,color:'#9ca3af'}}>Paths are relative to the server Vault root. Use * for the entire Vault. Deny rules override Allow rules. Inheritance applies to child folders and files.</p>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(150px,1fr))',gap:7}}>
            <select value={aclSubjectType} onChange={e=>{setAclSubjectType(e.target.value);setAclSubjectID(e.target.value==='role'?'user':String(users.find(u=>u.role!=='super_admin')?.id||''));}} style={{padding:8,background:'#0f172a',color:'white',border:'1px solid #475569',borderRadius:6}}>
              <option value="role">Role</option><option value="user">User</option>
            </select>
            {aclSubjectType==='role' ? <select value={aclSubjectID} onChange={e=>setAclSubjectID(e.target.value)} style={{padding:8,background:'#0f172a',color:'white',border:'1px solid #475569',borderRadius:6}}>{roles.filter(r=>r.name!=='super_admin').map(r=><option key={r.id} value={r.name}>{r.name}</option>)}</select> :
              <select value={aclSubjectID} onChange={e=>setAclSubjectID(e.target.value)} style={{padding:8,background:'#0f172a',color:'white',border:'1px solid #475569',borderRadius:6}}>{users.filter(u=>u.role!=='super_admin').map(u=><option key={u.id} value={String(u.id)}>{u.username} (ID {u.id})</option>)}</select>}
            <input value={aclPath} onChange={e=>setAclPath(e.target.value)} placeholder="Vault path, e.g. Apple/MacBook" style={{padding:8,background:'#0f172a',color:'white',border:'1px solid #475569',borderRadius:6}} />
            <select value={aclPermission} onChange={e=>setAclPermission(e.target.value)} style={{padding:8,background:'#0f172a',color:'white',border:'1px solid #475569',borderRadius:6}}>{['read','upload','download','modify','delete','manage'].map(x=><option key={x}>{x}</option>)}</select>
            <select value={aclEffect} onChange={e=>setAclEffect(e.target.value)} style={{padding:8,background:'#0f172a',color:'white',border:'1px solid #475569',borderRadius:6}}><option value="allow">Allow</option><option value="deny">Deny</option></select>
            <label style={{display:'flex',alignItems:'center',gap:7,fontSize:12}}><input type="checkbox" checked={aclInherit} onChange={e=>setAclInherit(e.target.checked)}/> Apply to child folders</label>
            <button disabled={busy || !aclSubjectID || !aclPath.trim()} onClick={()=>void saveACLRule()}>Save ACL rule</button>
          </div>
          <div style={{overflowX:'auto'}}>
            <table style={table}><thead><tr>{['Subject','Vault path','Permission','Effect','Inheritance','Action'].map(x=><th key={x} style={cell}>{x}</th>)}</tr></thead>
              <tbody>{aclRules.map(rule=><tr key={rule.id}><td style={cell}>{rule.subject_type}: {rule.subject_id}</td><td style={cell}>{rule.resource_path}</td><td style={cell}>{rule.permission}</td><td style={cell}>{rule.effect}</td><td style={cell}>{rule.inherit?'Yes':'No'}</td><td style={cell}><button disabled={busy} onClick={()=>void deleteACLRule(rule.id)}>Delete</button></td></tr>)}</tbody>
            </table>
          </div>
        </section>
        <section style={{display:'grid',gap:9}}>
          <h3 style={{margin:0,fontSize:14}}>Vault folder management</h3>
          <div style={{display:'flex',gap:7,flexWrap:'wrap'}}>
            <input value={createFolder} onChange={e=>setCreateFolder(e.target.value)} placeholder="New folder path, e.g. Apple/MacBook" style={{flex:'1 1 260px',minWidth:0,padding:8,borderRadius:6,border:'1px solid #475569',background:'#0f172a',color:'white'}} />
            <button disabled={busy || !createFolder.trim()} onClick={()=>void folderAction('POST',{path:createFolder.trim()})}>Create folder</button>
          </div>
          <div style={{display:'flex',gap:7,flexWrap:'wrap'}}>
            <input value={moveFrom} onChange={e=>setMoveFrom(e.target.value)} placeholder="Existing folder path" style={{flex:'1 1 200px',minWidth:0,padding:8,borderRadius:6,border:'1px solid #475569',background:'#0f172a',color:'white'}} />
            <input value={moveTo} onChange={e=>setMoveTo(e.target.value)} placeholder="New folder path" style={{flex:'1 1 200px',minWidth:0,padding:8,borderRadius:6,border:'1px solid #475569',background:'#0f172a',color:'white'}} />
            <button disabled={busy || !moveFrom.trim() || !moveTo.trim()} onClick={()=>void folderAction('PATCH',{path:moveFrom.trim(),new_path:moveTo.trim()})}>Rename / Move</button>
          </div>
          <div style={{display:'flex',gap:7,flexWrap:'wrap'}}>
            <input value={deleteFolder} onChange={e=>setDeleteFolder(e.target.value)} placeholder="Empty folder path to delete" style={{flex:'1 1 260px',minWidth:0,padding:8,borderRadius:6,border:'1px solid #475569',background:'#0f172a',color:'white'}} />
            <button disabled={busy || !deleteFolder.trim()} onClick={()=>void folderAction('DELETE',{path:deleteFolder.trim()})}>Delete empty folder</button>
          </div>
          <small style={{color:'var(--text-secondary, #9ca3af)'}}>All paths are relative to the server Vault root. Folder deletion is allowed only when the folder is empty. Every operation is audited.</small>
        </section>
        <section style={{display:'grid',gap:8}}>
          <h3 style={{margin:0,fontSize:14}}>Recent activity ({events.length})</h3>
          <div style={{display:'flex',gap:7,flexWrap:'wrap'}}>
            <input value={auditUsername} onChange={e=>setAuditUsername(e.target.value)} placeholder="Filter username" style={{flex:'1 1 130px',minWidth:0,padding:8,borderRadius:6,border:'1px solid #475569',background:'#0f172a',color:'white'}} />
            <input value={auditAction} onChange={e=>setAuditAction(e.target.value)} placeholder="Filter action" style={{flex:'1 1 150px',minWidth:0,padding:8,borderRadius:6,border:'1px solid #475569',background:'#0f172a',color:'white'}} />
            <select value={auditResult} onChange={e=>setAuditResult(e.target.value)} style={{padding:8,borderRadius:6,border:'1px solid #475569',background:'#0f172a',color:'white'}}><option value="">All results</option><option value="200">200 Success</option><option value="201">201 Created</option><option value="400">400 Bad request</option><option value="403">403 Denied</option><option value="404">404 Not found</option><option value="500">500 Server error</option></select>
            <button disabled={busy} onClick={()=>void filterAudit()}>Filter activity</button>
            <button disabled={busy} onClick={()=>{setAuditUsername('');setAuditAction('');setAuditResult('');void (async()=>{const response=await fetch('/api/central/audit?limit=200',{cache:'no-store'});if(response.ok){const data=await response.json() as {events:AuditEvent[]};setEvents(data.events);}})();}}>Clear</button>
          </div>
          <div style={{overflow:'auto',maxHeight:330,border:'1px solid var(--border, #334155)',borderRadius:8}}>
            <table style={table}><thead><tr>{['UTC time','Account','Action','Resource','Client IP','Result'].map(x=><th key={x} style={{...cell,position:'sticky',top:0,background:'var(--panel, #111827)'}}>{x}</th>)}</tr></thead>
              <tbody>{events.map(e=><tr key={e.id}>
                <td style={cell}>{e.occurred_at}</td><td style={cell}>{e.username} ({e.role})</td><td style={cell}>{e.action}</td><td style={{...cell,maxWidth:260,overflowWrap:'anywhere'}}>{e.resource}</td><td style={cell}>{e.source_ip}</td><td style={cell}>{e.result_code}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </section>
        <div style={{fontSize:11,color:'var(--text-secondary, #9ca3af)'}}>Audit entries are server-generated. This panel does not expose password hashes, session tokens, or file contents.</div>
      </section>
    </div>}
  </>;
}
